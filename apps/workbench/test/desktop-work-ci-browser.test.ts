// The 任务 tab of a session of one's own (canvas boards 77 and 78): where its pull request has got to, and what was found of each thing to try.
// See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptanceConditions } from "@evoloop/contracts";
import { renderAcceptance } from "@evoloop/core/live-use";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, stood, open, pages, push, taskId, sessionId, sessionKey } from "./desktop-pages-harness";
import { waitingMap } from "./desktop-task-kit";

const tester = uuid(101), delivery = (n: number) => ({ id: uuid(400 + n), taskId, taskRevisionId: "rev", actorId: uuid(100), createdAt: at(10 * n), technicalResult: "passed", technicalEvidence: "自己跑过一遍", artifactRef: "https://example.test/pull/128", artifactRevision: `${n}`.repeat(40) });
const conditions = ["手机宽 390，按钮不超出", "键盘弹出来，按钮还看得见"], expects = ["按钮右边留出空", "停在键盘上面"];
// What counts as done is laid out by the service's own hand, and a record keeps the whole line read back out of it, not the short 怎么试.
const items = conditions.map((how, index) => ({ how, expect: expects[index]! }));
const acceptance = renderAcceptance(items, undefined), lines = acceptanceConditions(acceptance);
const task = (more: Record<string, unknown> = {}) => ({
  task: { id: taskId, title: "登录页移动端修复", state: "in_progress", owner: uuid(100), content: "", currentRevisionId: "rev", version: 3 },
  revision: { id: "rev", content: "", acceptance, createdAt: at(1), basisSetId: null }, basis: null,
  proposal: { consumer: tester, acceptanceMode: "agent_allowed", completionBoundary: "used", acceptanceItems: items },
  deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [], completion: { boundary: "used", met: false, handedOver: null, liveUse: null }, ...more,
});
/** What the one trying it said of one delivery, condition by condition. */
const looked = (n: number, of: number, results: Array<[string, string?]>) => ({ id: uuid(500 + n), taskId, deliveryId: uuid(400 + of), observer: tester, actorId: tester, result: results.some(([result]) => result === "failed") ? "failed" : "used",
  reason: "看过了", evidence: "看过了", observerKind: "agent", projectId: uuid(1), createdAt: at(10 * of + 2 + n), conditionReview: { results: results.map(([result, seen], index) => ({ number: index + 1, condition: lines[index], result, ...seen ? { seen, reason: seen } : {} })) } });
const work = (step: string, more: Record<string, unknown> = {}) => ({ taskId, step, failures: 0, why: null, since: at(30), mergedAt: null, ...more });
const session = (more: Record<string, unknown> = {}) => ({ projectId: uuid(1), id: uuid(601), seatId: uuid(701), sessionId: uuid(801), sessionKey: `owned:${uuid(801)}`,
  title: "登录页修一下", mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null,
  firstMessage: null, activity: "idle", waitingYou: false, changes: null, pullRequest: { number: 128, url: "https://example.test/pull/128", state: "open" }, createdAt: at(0), lastAt: "2025-12-31T02:00:00Z", version: 1, ...more });
const scene = (own: unknown, detail: unknown = task(), more: Record<string, unknown> = {}) => ({ clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
  "resource:ownOptions": read({ allowed: true, reason: null, repositories: [], models: [], terminal: false }), "resource:ownSessions": read([own]),
  ...detail === null ? {} : { [`resource:task:${taskId}`]: read(detail) },
  "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] }, { id: "m2", name: "独立体验", roleId: tester, chat: { sessionKey: "owned:tester" }, sessionId: uuid(202), state: "idle", sessionIds: [uuid(202)] }] }), ...more },
  sceneReads: { "changes:branch": { range: "branch", base: "main", branch: "fix/x", asOf: at(30), tree: "t", truncated: false, unavailable: null, undo: { available: false, reason: "不能撤", restore: null },
    files: [{ path: "src/LoginPage.tsx", change: "modified", added: 24, removed: 9, patch: null, patchTruncated: false }] } } });

/** The session's page, its right half turned to the pull request. */
async function toTab(page: any, name: "任务" | "PR") {
  await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下/ }).click();
  await page.getByRole("tab", { name }).click();
  return page.getByRole("tabpanel", { name });
}
/** What is written under 试: who, and when. */
const tried = (panel: any) => panel.getByRole("list", { name: "走到哪" }).getByRole("listitem").nth(1).innerText();
const marks = (panel: any) => panel.getByRole("list", { name: "走到哪" }).getByRole("img").evaluateAll((all: Element[]) => all.map(each => each.getAttribute("aria-label")));

/** The row of tabs held narrower than its tabs, so that they do not all fit whatever a font makes of their words. */
const squeeze = (page: any) => page.addStyleTag({ content: 'div:has(> div > [aria-label="现场页签"]) { max-width: 160px }' });

test("the desktop pages: the 任务 tab of a session's pull request", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("without anybody to try it the tab is PR, as before", async t => {
    const { page } = await open(t, dist, scene(session()));
    const panel = await toTab(page, "PR");
    await panel.getByRole("button", { name: "打开" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("tab", { name: "任务" }).count(), 0);
  });

  for (const [added, removed, totals] of [[22, 0, ["+22"]], [0, 9, ["−9"]], [0, 0, []], [22, 9, ["+22", "−9"]]] as const) {
    await t.test(`the PR footer shows the file count and nonzero totals (${added} added, ${removed} removed)`, async t => {
      const made = scene(session());
      const branch = made.sceneReads["changes:branch"], file = branch.files[0]!;
      branch.files = [{ ...file, added, removed }, { ...file, path: "src/styles.css", added: 0, removed: 0 }];
      const { page } = await open(t, dist, made);
      const panel = await toTab(page, "PR");
      const footer = panel.getByRole("button", { name: "看改动" }).locator("..");
      await footer.getByText("2 个文件", { exact: true }).waitFor({ timeout: 5_000 });
      assert.deepEqual((await footer.innerText()).match(/[+−]\d+/g) ?? [], totals);
    });
  }

  await t.test("the changes footer keeps its gray dot until every check has passed", async t => {
    const checks = (status: string) => ({ at: at(30), head: "a".repeat(40), more: 0, conflict: "none",
      items: ["success", status === "failure" ? "pending" : "skipped", status].map((status, index) => ({ name: `check ${index}`, status, detailsUrl: null })) });
    const own = (status: string, version: number) => session({ changes: { files: 0, added: 0, removed: 0 }, checks: checks(status), version });
    const { page } = await open(t, dist, scene(own("pending", 1)));
    const panel = await toTab(page, "PR");
    await panel.getByRole("button", { name: "看改动" }).click();
    const footer = page.getByRole("group", { name: "PR 走到哪" });
    await footer.getByText("检查过了 2 / 3").waitFor({ timeout: 5_000 });
    assert.equal(await footer.locator(".bg-idle").count(), 1);

    await push(page, "resource:ownSessions", read([own("failure", 2)]));
    await footer.getByText("检查过了 1 / 3").waitFor({ timeout: 5_000 });
    assert.equal(await footer.locator(".bg-idle").count(), 1);

    await push(page, "resource:ownSessions", read([own("success", 3)]));
    await footer.getByText("检查过了 3 / 3").waitFor({ timeout: 5_000 });
    const sign = footer.locator("svg.lucide-check");
    assert.equal(await sign.count(), 1);
    const ring = await sign.evaluate((element: Element) => {
      const style = getComputedStyle(element.parentElement!);
      const probe = document.createElement("span"); probe.style.color = "var(--role-green)"; element.parentElement!.append(probe);
      const green = getComputedStyle(probe).color; probe.remove();
      return { rounded: parseFloat(style.borderRadius) >= element.parentElement!.clientWidth / 2,
        outlined: parseFloat(style.borderTopWidth) > 0 && style.borderTopColor === green,
        greenCheck: getComputedStyle(element).color === green };
    });
    assert.deepEqual(ring, { rounded: true, outlined: true, greenCheck: true });
  });

  await t.test("it failed twice and is being changed: what failed is first, with what was seen, and the count is said", async t => {
    const detail = task({ deliveries: [delivery(1), delivery(2)], observations: [looked(1, 1, [["passed", "按钮右边离屏幕 24"], ["failed", "按钮被键盘挡住"]]), looked(2, 2, [["passed", "按钮右边离屏幕 24"], ["failed", "横过来拿还是挡住"]])] });
    const { page } = await open(t, dist, scene(session({ work: work("fixing", { failures: 2 }), activity: "working" }), detail));
    const panel = await toTab(page, "任务");
    await panel.getByRole("status").filter({ hasText: "在改，第 2 次" }).waitFor({ timeout: 5_000 });
    assert.equal(await panel.locator("header").first().evaluate((element: Element) => getComputedStyle(element).paddingLeft), "16px", "as far from the edge as the other tabs are");
    assert.deepEqual(await marks(panel), ["做：完", "试：没过", "上线：还没到", "真用过：还没到"]);
    const rows = panel.getByRole("list", { name: "逐条" }).getByRole("listitem");
    assert.deepEqual((await rows.allInnerTexts()).map((row: string) => row.split("\n").map(line => line.trim()).filter(Boolean)),
      [["键盘弹出来，按钮还看得见", "横过来拿还是挡住"], ["手机宽 390，按钮不超出", "按钮右边离屏幕 24"]]);
    // At rest nobody is changing it.
    await push(page, "resource:ownSessions", read([session({ work: work("fixing", { failures: 2 }), version: 2 })]));
    await panel.getByRole("status").filter({ hasText: "没过，第 2 次" }).waitFor({ timeout: 5_000 });
    assert.equal(await panel.getByText("最近一次试出来的").count(), 0);
    // Stopped for something other than three failures: what was tried is said to be of the delivery before.
    await push(page, "resource:ownSessions", read([session({ work: work("leader", { failures: 2, why: "看了两次，还有没看成的。已经告诉组长。" }), version: 3 })]));
    await panel.getByRole("status").filter({ hasText: "停住了" }).waitFor({ timeout: 5_000 });
    assert.equal(await panel.getByRole("status").filter({ hasText: "停住了" }).locator("i").evaluate((dot: Element) => getComputedStyle(dot).backgroundColor),
      await page.evaluate(() => { const probe = document.createElement("i"); probe.style.backgroundColor = "var(--danger)"; document.body.append(probe); const seen = getComputedStyle(probe).backgroundColor; probe.remove(); return seen; }), "a red dot, as every stop has");
    assert.deepEqual(await marks(panel), ["做：完", "试：停在这", "上线：还没到", "真用过：还没到"]);
    assert.equal(await panel.getByText("最近一次试出来的").count(), 1);
    await push(page, "resource:ownSessions", read([session({ work: work("checks_running", { why: "PR 又改成草稿了，标成可以看了再接着。" }), version: 4 })]));
    await panel.getByRole("status").filter({ hasText: "还没到试" }).waitFor({ timeout: 5_000 });
    assert.equal(await panel.getByText("最近一次试出来的").count(), 1);
    // Handed in again and not tried yet: what shows is of the one before that, and each line says so itself.
    await push(page, `resource:task:${taskId}`, read({ ...detail, deliveries: [delivery(1), delivery(2), delivery(3)] }));
    await panel.getByText("前一版：", { exact: false }).first().waitFor({ timeout: 5_000 });
    assert.equal(await panel.getByText("最近一次试出来的").count(), 0);
    // And the time the one before was tried is not put under the trial of this one.
    await push(page, "resource:ownSessions", read([session({ work: work("trying"), version: 5 })]));
    await panel.getByRole("status").filter({ hasText: "在试新的一版" }).waitFor({ timeout: 5_000 });
    assert.match(await tried(panel), /^试\s+独立体验$/);
  });

  await t.test("the steps come from the service as they change; one this client does not know is only explained", async t => {
    const { page } = await open(t, dist, scene(session({ work: work("trying") }), task({ deliveries: [delivery(1)] })));
    const panel = await toTab(page, "任务");
    await panel.getByRole("status").filter({ hasText: "独立体验在试" }).waitFor({ timeout: 5_000 });
    assert.match(await panel.getByRole("list", { name: "逐条" }).innerText(), /应该看到：停在键盘上面/);
    await panel.getByRole("button", { name: "去看它试" }).waitFor();
    const to = (step: string, more: Record<string, unknown> = {}, version = 2) => push(page, "resource:ownSessions", read([session({ work: work(step, more), version })]));
    await to("used", {}, 2);
    await panel.getByRole("status").filter({ hasText: "用过了，都对" }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await marks(panel), ["做：完", "试：完", "上线：完", "真用过：完"]);
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下 用过了/ }).waitFor({ timeout: 5_000 });
    assert.equal(await panel.getByRole("button", { name: "我用着不对" }).count(), 0);
    await to("owner_only", {}, 3);
    await panel.getByRole("button", { name: "我用着不对" }).waitFor({ timeout: 5_000 });
    await to("asks_owner", {}, 4);
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下 等你/ }).waitFor({ timeout: 5_000 });
    await to("a_newer_one", { why: "这一步这台客户端还不认得" }, 5);
    await panel.getByText("这一步这台客户端还不认得").waitFor({ timeout: 5_000 });
    assert.equal(await panel.getByRole("list", { name: "走到哪" }).count(), 0);
  });

  await t.test("not registered says why; a task not read yet is said to be not read, with no list made up", async t => {
    const { page } = await open(t, dist, scene(session({ work: work("not_registered", { taskId: null, why: "这个 PR 改了页面。改页面的要先有画稿，现在还不会自动登记。" }) }), null));
    const panel = await toTab(page, "任务");
    await panel.getByText("这个 PR 改了页面。改页面的要先有画稿，现在还不会自动登记。").waitFor({ timeout: 5_000 });
    await panel.getByRole("status").filter({ hasText: "还没登记成任务" }).waitFor();
    assert.equal(await panel.getByRole("list", { name: "逐条" }).count(), 0);
    await push(page, "resource:ownSessions", read([session({ work: work("trying"), version: 2 })]));
    await panel.locator("[aria-busy=true]").waitFor({ timeout: 5_000 });
    assert.equal(await panel.getByRole("list", { name: "逐条" }).count(), 0);
  });

  await t.test("with no connection nothing is said to be going on", async t => {
    const { page } = await open(t, dist, scene(session({ work: work("trying") }), task({ deliveries: [delivery(1)] })));
    const panel = await toTab(page, "任务");
    await panel.getByRole("status").filter({ hasText: "独立体验在试" }).waitFor({ timeout: 5_000 });
    await push(page, "link", { state: "offline", since: at(0), heardAt: at(0), error: { code: "UNREACHABLE", message: "连不上服务。" } });
    await panel.getByRole("status").filter({ hasText: /^离线$/ }).waitFor({ timeout: 5_000 });
  });

  await t.test("merged and not installed: one column whatever was written since, and no count of files that the merge has emptied", async t => {
    const after = { ...looked(3, 1, [["passed", "按钮右边离屏幕 24"], ["passed", "停在键盘上面"]]), createdAt: at(40) };
    const detail = task({ deliveries: [delivery(1)], observations: [after] });
    const { page } = await open(t, dist, scene(session({ pullRequest: { number: 128, url: "https://example.test/pull/128", state: "merged" }, work: work("to_install", { mergedAt: at(20), why: "没等试完就合了。" }) }), detail));
    const panel = await toTab(page, "任务");
    await panel.getByRole("list", { name: "逐条" }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await marks(panel), ["做：完", "试：还没到", "上线：在做", "真用过：还没到"]);
    assert.equal(await panel.getByText("上线后").count(), 0);
    assert.doesNotMatch(await panel.innerText(), /个文件|\+\d+\s+−\d+/);
    await panel.getByRole("button", { name: "看改动" }).waitFor();
  });

  await t.test("the foot's numbers are the pull request's, never what is read of the branch; not known, not a word", async t => {
    // Three files went with the pull request and four more are only on this computer. The read of the branch gives all seven alike.
    const made = scene(session({ work: work("to_merge", { size: { files: 3, added: 24, removed: 9 } }) }), task({ deliveries: [delivery(1)] }));
    made.sceneReads["changes:branch"].files = Array.from({ length: 7 }, (_, n) => ({ path: `src/f${n}.ts`, change: "modified", added: 1, removed: 0, patch: null, patchTruncated: false }));
    const { page } = await open(t, dist, made);
    const panel = await toTab(page, "任务");
    await panel.getByText("3 个文件").waitFor({ timeout: 5_000 });
    assert.match(await panel.innerText(), /\+24\s+−9/);
    assert.doesNotMatch(await panel.innerText(), /7 个文件/);
    // Not known yet, and a service that does not say: nothing, and no 0.
    for (const [version, more] of [[2, { size: null }], [3, {}]] as const) {
      await push(page, "resource:ownSessions", read([session({ work: work("to_merge", more), version })]));
      await page.waitForTimeout(300);
      assert.doesNotMatch(await panel.innerText(), /个文件|\+\d+\s+−\d+/);
    }
  });

  await t.test("tried and nothing says whose turn it is: only that it was tried, in grey, and marked as standing there", async t => {
    const { page } = await open(t, dist, scene(session({ work: work("to_merge") }), task({ deliveries: [delivery(1)], observations: [looked(1, 1, [["passed", "按钮右边离屏幕 24"], ["passed", "停在键盘上面"]])] })));
    const panel = await toTab(page, "任务");
    const status = panel.getByRole("status").filter({ hasText: "试过了" });
    await status.waitFor({ timeout: 5_000 });
    assert.equal((await status.innerText()).trim(), "试过了");
    assert.match(await status.getAttribute("class"), /text-text-secondary/);
    assert.deepEqual(await marks(panel), ["做：完", "试：完", "上线：停在这", "真用过：还没到"]);
    // With room, the four steps stand in one row.
    await page.setViewportSize({ width: 1440, height: 900 });
    const steps = panel.getByRole("list", { name: "走到哪" }).getByRole("listitem");
    assert.equal((await steps.first().boundingBox())!.y, (await steps.last().boundingBox())!.y);
  });

  await t.test("whose turn it is once tried: the tab names whom the Task's own page names", async t => {
    const other = uuid(398), assigned = `resource:taskAssignment:${taskId}`;
    const mapped = (entry: Record<string, unknown> | null) => {
      const map = waitingMap(), first = { ...map.tasks[0]!, title: "登录页移动端修复", place: "waiting_other", forYou: false, waitingOn: "统筹", ...entry };
      return read({ ...map, tasks: entry === null ? [] : [first, { ...map.tasks[0]!, id: other, title: "先修接口" }] });
    };
    const made = scene(session({ work: work("to_merge") }), task({ deliveries: [delivery(1)], observations: [looked(1, 1, [["passed", "按钮右边离屏幕 24"], ["passed", "停在键盘上面"]])] }));
    const resources: Record<string, unknown> = made.resources;
    resources["resource:goalMap"] = mapped({});
    resources[assigned] = read({ assignment: { state: "assigned", target: { kind: "owned", sessionId } } });
    const { page } = await open(t, dist, made);
    const panel = await toTab(page, "任务");
    const says = async (words: string) => {
      const status = panel.getByRole("status").filter({ hasText: "试过了" });
      await page.waitForFunction((words: string) => [...document.querySelectorAll('section[aria-label="任务"] [role="status"]')].some(each => each.textContent === words), words, { timeout: 5_000 });
      // Who it waits for changes the words alone.
      assert.match(await status.getAttribute("class"), /text-text-secondary/);
      assert.deepEqual(await marks(panel), ["做：完", "试：完", "上线：停在这", "真用过：还没到"]);
    };
    await says("试过了，等统筹");
    await push(page, "resource:goalMap", mapped({ place: "waiting_you", forYou: true, waitingOn: null }));
    await says("试过了，等你");
    // Waiting for another Task is not waiting for a person.
    await push(page, "resource:goalMap", mapped({ waitingTaskId: other }));
    await says("试过了");
    await push(page, "resource:goalMap", mapped(null));
    await says("试过了");
    // A question of this Task that waits for me is my turn, wherever the map has it.
    await push(page, "resource:goalMap", mapped({}));
    await says("试过了，等统筹");
    await push(page, "resource:decisions", read({ items: [], observedAt: at(59), recentlyAnswered: [], recentlyExpired: [], sessionQuestions: [{ id: uuid(821), sessionId, taskId, title: "会话在等你回答",
      detail: "导出放在哪", proposedBy: uuid(101), at: at(1), version: 1, turnId: "t1", itemId: null, isBlocking: true, state: "pending", source: null, canReply: true, reason: null, response: null,
      createdAt: at(1), updatedAt: at(1), questions: [{ id: "where", header: "", question: "导出放在哪", isOther: true, options: [{ label: "桌面", description: "" }] }] }] }));
    await says("试过了，等你");
    await push(page, "resource:decisions", read({ items: [], observedAt: at(59), recentlyAnswered: [], recentlyExpired: [], sessionQuestions: [] }));
    await says("试过了，等统筹");
    await panel.getByRole("button", { name: "登录页移动端修复" }).click();
    await page.getByRole("button", { name: "铺满" }).click();
    await page.getByRole("complementary", { name: "这件任务" }).getByRole("region", { name: "轮到谁", exact: true }).getByText("统筹").waitFor({ timeout: 5_000 });
  });

  await t.test("看改动 opens what this branch has, this once, and says how much of it is not committed", async t => {
    const made = scene(session({ work: work("to_merge"), changes: { files: 2 } }), task({ deliveries: [delivery(1)] }));
    const reads: Record<string, any> = made.sceneReads, branch = reads["changes:branch"];
    reads["changes:uncommitted"] = { ...branch, range: "uncommitted", files: ["notes.txt", "todo.txt"].map(path => ({ ...branch.files[0]!, path })) };
    const { page } = await open(t, dist, made);
    const panel = await toTab(page, "任务");
    const changes = page.getByRole("region", { name: "改动" }), note = changes.getByText("个还没提交"), tab = page.getByRole("tab", { name: /^改动/ });
    const showing = (name: string) => changes.getByRole("button", { name: `看哪些改动：${name}` }).waitFor({ timeout: 5_000 });
    const pick = async (name: string) => { await changes.getByRole("button", { name: /^看哪些改动/ }).click(); await page.getByRole("menuitem", { name }).click(); await showing(name); };
    const look = async () => { await page.getByRole("tab", { name: "任务" }).click(); await panel.getByRole("button", { name: "看改动" }).click(); await showing("这条分支的"); };
    const back = async () => { await page.getByRole("tab", { name: "任务" }).click(); await tab.click(); };
    const count = async () => (await tab.innerText()).replace(/\D/g, "");
    await tab.click();
    await showing("还没提交的");
    assert.equal(await note.count(), 0);
    await look();
    await changes.getByTitle("src/LoginPage.tsx", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal((await note.innerText()).trim(), "其中 2 个还没提交");
    assert.doesNotMatch(await note.getAttribute("class"), /text-text-secondary|text-warning|muted/);
    // Looked at once: coming to the changes from anywhere else is as it was, and so is the number on their tab.
    await back();
    await showing("还没提交的");
    await changes.getByText("notes.txt").waitFor({ timeout: 5_000 });
    assert.equal(await count(), "2");
    // What the person picked themselves is still picked afterwards.
    await pick("本轮改动");
    await look();
    await back();
    await showing("本轮改动");
    // And picking from the menu while looking is a pick like any other.
    await look();
    await pick("还没提交的");
    assert.equal(await note.count(), 0);
    await back();
    await showing("还没提交的");

    await look();
    // Nothing that is not committed: nothing to say of it.
    await push(page, "resource:ownSessions", read([session({ work: work("to_merge"), changes: { files: 0 }, version: 2 })]));
    await note.waitFor({ state: "detached", timeout: 5_000 });

    // The branch not read: how many of it are not committed is not said either.
    reads["changes:branch"] = { ...branch, files: [], unavailable: "这一段读不了" };
    const again = (await open(t, dist, made)).page;
    await (await toTab(again, "任务")).getByRole("button", { name: "看改动" }).click();
    await again.getByText("这一段读不了").waitFor({ timeout: 5_000 });
    assert.equal(await again.getByText("个还没提交").count(), 0);
  });

  await t.test("where the right half's tabs do not all fit, it says on which side there are more", async t => {
    const { page } = await open(t, dist, scene(session({ work: work("to_merge") }), task({ deliveries: [delivery(1)] })));
    // The narrowest at which there are still two sides: under it the tabs have the whole width.
    await page.setViewportSize({ width: 980, height: 700 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下/ }).click();
    const tight = await squeeze(page);
    const list = page.getByRole("tablist", { name: "现场页签" }), right = page.getByRole("button", { name: "右边还有" }), left = page.getByRole("button", { name: "左边还有" });
    // Whether a tab is wholly inside what is seen of the row.
    const seen = (name: RegExp) => list.getByRole("tab", { name }).evaluate((tab: Element) => { const box = tab.parentElement!.parentElement!.getBoundingClientRect(), own = tab.getBoundingClientRect(); return own.left >= box.left - 1 && own.right <= box.right + 1; });
    // Pressed until there is no more on that side.
    const toEnd = async (button: typeof right) => { for (let pressed = 0; pressed < 6 && await button.count(); pressed++) { await button.click({ timeout: 1_000 }).catch(() => {}); await page.waitForTimeout(150); } };
    await list.getByRole("tab", { name: /^预览/ }).click();
    await right.waitFor({ timeout: 5_000 });
    assert.equal(await left.count(), 0);
    assert.equal(await seen(/^任务$/), false, "the last tab is out of sight to begin with");
    await toEnd(right);
    await left.waitFor({ timeout: 5_000 });
    assert.equal(await seen(/^任务$/), true);
    // The one turned to is brought into sight, however far along it is.
    await toEnd(left);
    await list.getByRole("tab", { name: "任务" }).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => { const tab = document.querySelector('[role="tab"][aria-selected="true"]')!, box = tab.parentElement!.parentElement!.getBoundingClientRect(); return tab.getBoundingClientRect().right <= box.right + 1; }, undefined, { timeout: 5_000 });
    await tight.evaluate((style: Element) => style.remove());
    await page.setViewportSize({ width: 1440, height: 900 });
    await right.waitFor({ state: "detached", timeout: 5_000 });
    await left.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("a tab that grows after one was turned to leaves that one in sight, unless the person has since moved the row by hand", async t => {
    const own = (files: number) => session({ work: work("to_merge"), changes: { files } });
    const made = scene(own(2), task({ deliveries: [delivery(1)] }));
    // A list of what is not committed that was cut short: the number on 改动 is then the service's own count.
    const reads: Record<string, any> = made.sceneReads, branch = reads["changes:branch"];
    reads["changes:uncommitted"] = { ...branch, range: "uncommitted", truncated: true };
    const { page } = await open(t, dist, made);
    await page.setViewportSize({ width: 980, height: 700 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下/ }).click();
    await squeeze(page);
    const list = page.getByRole("tablist", { name: "现场页签" }), left = page.getByRole("button", { name: "左边还有" });
    const changes = list.getByRole("tab", { name: /^改动/ }), mine = list.getByRole("tab", { name: "任务" });
    const scrolled = () => list.evaluate((row: Element) => row.parentElement!.scrollLeft);
    // Wholly inside what is seen of the row, and not under the button that says there is more.
    const clear = (tab: typeof mine) => tab.evaluate((each: Element) => { const box = each.getBoundingClientRect(); return [box.left + 3, box.right - 3].every(x => each.contains(document.elementFromPoint(x, box.top + box.height / 2))); });
    /** What the row does about a change of size is done by the time two frames have been drawn. */
    const drawn = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    /** More files to be committed: the number on 改动 grows, and every tab after it moves along. */
    const grow = async (files: number) => {
      await push(page, "resource:ownSessions", read([{ ...own(files), version: files }]));
      await changes.filter({ hasText: String(files) }).waitFor({ timeout: 5_000 });
      await drawn();
    };
    const byButton = async () => { for (let pressed = 0; pressed < 6 && await left.count(); pressed++) { await left.click({ timeout: 1_000 }).catch(() => {}); await page.waitForTimeout(150); } };
    const turnToMine = async () => { await changes.click(); await mine.focus(); await page.keyboard.press("Enter"); await drawn(); };
    await mine.click();
    await drawn();
    assert.equal(await clear(mine), true, "in sight when turned to");
    await grow(12345);
    assert.equal(await clear(mine), true, "still in sight after another grew");
    // Moved by hand, by the button: it stays where it was put.
    await byButton();
    assert.equal(await clear(mine), false);
    await grow(123456);
    assert.equal(await scrolled(), 0, "not taken back from the button");
    // Turned to again, it is looked after again.
    await turnToMine();
    await grow(12345678);
    assert.equal(await clear(mine), true, "looked after again once turned to");
    // The keyboard gone to a tab out of sight: the row goes to it, and stays with it.
    const first = list.getByRole("tab", { name: /^预览/ });
    await first.focus();
    await drawn();
    assert.equal(await clear(first), true);
    const there = await scrolled();
    await grow(123456789);
    assert.equal(await scrolled(), there, "not taken back from the keyboard");
    // By the wheel.
    await turnToMine();
    await list.hover();
    await page.mouse.wheel(-2_000, 0);
    await page.waitForFunction(() => document.querySelector('[role="tablist"][aria-label="现场页签"]')!.parentElement!.scrollLeft === 0, undefined, { timeout: 5_000 });
    await grow(1234567890);
    assert.equal(await scrolled(), 0, "not taken back from the wheel");
    // Where they all fit nothing can be moved: a swipe or the keyboard over the row leaves the tab turned to looked after.
    await turnToMine();
    await page.setViewportSize({ width: 1440, height: 900 });
    await drawn();
    await list.hover();
    await page.mouse.wheel(30, 5);
    await changes.focus();
    await page.setViewportSize({ width: 980, height: 700 });
    await drawn();
    assert.equal(await clear(mine), true, "in sight once the window is narrowed");
  });

  await t.test("in the smallest window the words of what is not committed have a place, and the menu keeps its own on one line", async t => {
    const { page } = await open(t, dist, scene(session({ work: work("to_merge"), changes: { files: 2 } }), task({ deliveries: [delivery(1)] })));
    await page.setViewportSize({ width: 760, height: 480 });
    const panel = await toTab(page, "任务");
    await panel.getByRole("button", { name: "看改动" }).click();
    const changes = page.getByRole("region", { name: "改动" }), note = changes.getByText("个还没提交");
    await note.waitFor({ timeout: 5_000 });
    const [said, frame, menu] = [(await note.boundingBox())!, (await changes.boundingBox())!, (await changes.getByRole("button", { name: /^看哪些改动/ }).boundingBox())!];
    assert.ok(said.x >= frame.x - 0.5 && said.x + said.width <= Math.min(760, frame.x + frame.width) + 0.5, `the words are inside: ${JSON.stringify([said, frame])}`);
    // Beside the menu where there is room, under it where there is none; never over it.
    assert.ok(said.x >= menu.x + menu.width || said.y >= menu.y + menu.height - 1, `not over the menu: ${JSON.stringify([said, menu])}`);
    // A row held to one line once squeezed the menu until its words stood one under another: the words are one line.
    const lines = await changes.getByRole("button", { name: /^看哪些改动/ }).evaluate((button: Element) => {
      const range = document.createRange(); range.selectNodeContents(button.firstChild!); return range.getClientRects().length;
    });
    assert.equal(lines, 1, `the menu's words stand on ${lines} lines`);
    assert.ok(await note.evaluate((each: HTMLElement) => each.scrollWidth <= each.clientWidth + 1 || getComputedStyle(each).overflowX === "visible"), "not cut off");
  });

  await t.test("at the smallest window nothing of it is cut off or lies off to the side", async t => {
    const good: Array<[string, string?]> = [["passed", "按钮右边离屏幕 24"], ["passed", "停在键盘上面"]];
    const size = { files: 128, added: 12_345, removed: 6_789 };
    const { page } = await open(t, dist, scene(session({ work: work("to_merge", { size }) }), task({ deliveries: [delivery(1)], observations: [looked(1, 1, good)] })));
    await page.setViewportSize({ width: 760, height: 480 });
    const panel = await toTab(page, "任务");
    await panel.getByRole("status").first().waitFor({ timeout: 5_000 });
    // What is inside is no wider than what holds it, wherever that is not left to run over.
    const cut = () => panel.evaluate((root: Element) => [root, ...root.querySelectorAll("*")]
      .filter(each => each.scrollWidth > each.clientWidth + 1 && getComputedStyle(each).overflowX !== "visible").map(each => (each as HTMLElement).innerText.slice(0, 40)));
    assert.deepEqual(await cut(), []);
    const [button, frame] = [await panel.getByRole("button", { name: "看改动" }).boundingBox(), await panel.boundingBox()];
    assert.ok(button!.x + button!.width <= frame!.x + frame!.width + 0.5, "看改动 is inside the panel");
    // What is said of it goes under the name, or beside it where there is room, and never over it.
    const [name, said] = [await panel.getByRole("heading").boundingBox(), await panel.getByRole("status").first().boundingBox()];
    assert.ok(said!.y >= name!.y + name!.height - 1 || said!.x >= name!.x + name!.width - 1, "the words of where it stands run over the name");
    // Two columns as well, once installed and looked at again.
    await push(page, `resource:task:${taskId}`, read(task({ deliveries: [delivery(1)], observations: [looked(1, 1, good), { ...looked(3, 1, [["passed", "按钮右边离屏幕 24"], ["failed", "正式站上横过来就挡住"]]), createdAt: at(40) }] })));
    await push(page, "resource:ownSessions", read([session({ pullRequest: { number: 128, url: "https://example.test/pull/128", state: "merged" }, work: work("used_bad", { mergedAt: at(20) }), version: 2 })]));
    await panel.getByText("上线后").first().waitFor({ timeout: 5_000 });
    assert.deepEqual(await cut(), []);
    // The right half is narrowest where there are only just two sides: narrower windows give its tab the whole width.
    await page.setViewportSize({ width: 980, height: 480 });
    await page.getByRole("button", { name: "收起右半边" }).waitFor({ timeout: 5_000 });
    await stood(page);
    assert.deepEqual(await cut(), [], "at 980");
    const [there, beside] = [await panel.getByRole("button", { name: "看改动" }).boundingBox(), await panel.boundingBox()];
    assert.ok(there!.x + there!.width <= beside!.x + beside!.width + 0.5, "看改动 is inside the panel at 980");
    const [title, status] = [await panel.getByRole("heading").boundingBox(), await panel.getByRole("status").first().boundingBox()];
    assert.ok(status!.y >= title!.y + title!.height - 1 || status!.x >= title!.x + title!.width - 1, "the words of where it stands run over the name at 980");
  });

  await t.test("after the merge and looked at again there are two columns, and the task is gone into from its name", async t => {
    const merged = at(20), after = { ...looked(3, 1, [["passed", "按钮右边离屏幕 24"], ["failed", "正式站上横过来就挡住"]]), createdAt: at(40) };
    const detail = task({ deliveries: [delivery(1)], observations: [looked(1, 1, [["passed", "按钮右边离屏幕 24"], ["passed", "停在键盘上面"]]), after] });
    const { page } = await open(t, dist, scene(session({ pullRequest: { number: 128, url: "https://example.test/pull/128", state: "merged" }, work: work("used_bad", { mergedAt: merged }) }), detail));
    const panel = await toTab(page, "任务");
    await panel.getByText("上线后").first().waitFor({ timeout: 5_000 });
    const first = panel.getByRole("list", { name: "逐条" }).getByRole("listitem").first();
    assert.match(await first.innerText(), /键盘弹出来[\s\S]*正式站上横过来就挡住/);
    assert.deepEqual(await first.getByRole("img").evaluateAll((all: Element[]) => all.map(each => each.getAttribute("aria-label"))), ["看过：完", "看过：没过"]);
    // At rest nobody is changing it; at work it is said to be.
    await panel.getByRole("status").filter({ hasText: "上线后不对" }).waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", read([session({ pullRequest: { number: 128, url: "https://example.test/pull/128", state: "merged" }, work: work("used_bad", { mergedAt: merged }), activity: "working", version: 2 })]));
    await panel.getByRole("status").filter({ hasText: "在改" }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await marks(panel), ["做：完", "试：完", "上线：完", "真用过：没过"]);
    // Under 试 stands when it was tried, not when it was looked at again once installed.
    assert.match(await tried(panel), /^试\s+独立体验，16:13$/);
    await panel.getByRole("button", { name: "登录页移动端修复" }).click();
    await page.getByRole("region", { name: "说明和验收" }).waitFor({ timeout: 5_000 });
  });
});
