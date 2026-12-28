// The Task's page once the pull request is merged: what was tried before the merge and what was looked at after it, side by side, and how long
// it has been merged with nobody using it. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptanceConditions } from "@evoloop/contracts";
import { renderAcceptance } from "@evoloop/core/live-use";
import { modulePath, skip, uuid, taskId, at, read, open, pages, push } from "./desktop-pages-harness";
import { taskKit, waitingMap } from "./desktop-task-kit";

const conditions = ["重放一遍", "只回第 1 条", "连发 3 条"];
const revision = { id: "rev", content: "## 出了什么事\n导出对不上", acceptance: conditions.map((text, index) => `${index + 1}. ${text}`).join("\n"),
  createdAt: at(1), basisSetId: null, actorId: "owner", reason: "写下任务" };
const state = { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 };
const address = "https://code.example/a/b/pull/12", other = "https://code.example/a/b/pull/13";

type One = [result: "passed" | "failed" | "notChecked", seen?: string];
const tried = (n: number, of: string, minute: number, results: One[]) => ({ id: uuid(n), deliveryId: of, observer: "tester", observerKind: "agent",
  actorId: "tester", result: "notUsed", reason: "看过了", evidence: "看过了", createdAt: at(minute), conditionReview: { taskRevisionId: "rev",
    results: results.map(([result, seen], index) => ({ number: index + 1, condition: conditions[index], result, ...result === "failed" ? { reason: seen ?? "不是这样" } : {},
      ...seen ? { seen } : {} })) } });
const pull = (number: number, url: string, state: string, mergedAt: string | null) =>
  ({ number, snapshot: { number, url, title: "改导出", state, mergedAt }, fetchedAt: at(50), stale: false, error: null });
const merged = [pull(12, address, "merged", at(10))];

test("the Task page: before and after the merge, of the delivery that stands", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, delivery, resource, scene, toTask } = taskKit();
  const handIn = (n: number, minute: number, more: Record<string, unknown> = {}) => ({ ...delivery, id: uuid(n), createdAt: at(minute), ...more });
  const first = handIn(302, 2), again = handIn(303, 4), last = handIn(304, 6, { artifactRef: address });
  const earlier = [tried(601, first.id, 3, [["passed"], ["failed", "第 1 回看到的"], ["passed"]]), tried(602, again.id, 5, [["passed"], ["failed", "第 2 回看到的"], ["passed"]])];
  const before = tried(603, last.id, 8, [["passed"], ["passed", "合并前看到第 2 条对了"], ["passed", "合并前看到第 3 条对了"]]);
  // The third was not looked at once merged.
  const after = tried(604, last.id, 20, [["passed"], ["failed", "合并后第 2 条不对"]]);
  const task = (more: Record<string, unknown> = {}) => detail({ task: state, revision, completion: undefined,
    proposal: { consumer: "tester", acceptanceMode: "independent_agent", completionBoundary: "delivered" },
    deliveries: [first, again, last], observations: [...earlier, before, after], ...more });
  /** As the map has it: with another, so that the page is what the Task is, with its tabs. */
  const waiting = (made: unknown, pulls: unknown[] = merged, clock = at(40)) => {
    const map = waitingMap(), set = scene(made, { clock });
    set.resources!["resource:goalMap"] = read({ ...map, tasks: [{ ...map.tasks[0]!, place: "waiting_other", forYou: false }] });
    set.resources![`resource:taskPullRequests:${taskId}`] = read({ projectId: uuid(1), items: pulls, note: null });
    return set;
  };
  const table = async (page: any) => {
    await page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name: /^验收/ }).click();
    const found = page.getByRole("region", { name: "说明和验收" }).getByRole("table", { name: "验收" });
    await found.waitFor({ timeout: 5_000 });
    return found;
  };
  const heads = async (found: any): Promise<string[]> => (await found.getByRole("columnheader").allInnerTexts()).slice(1);
  const marks = (found: any) => found.getByRole("row").evaluateAll((rows: Element[]) => rows.slice(1).map(row =>
    [...row.querySelectorAll('[role="cell"][data-mark]')].map(cell => cell.getAttribute("data-mark"))));
  const row = (found: any, number: number) => found.getByRole("row").nth(number);
  const split = (found: any) => found.getByRole("columnheader", { name: "合并后" }).waitFor({ timeout: 5_000 });

  await t.test("looked at once merged: the two columns only, the earlier times behind the count, and whose words are said", async t => {
    const { page } = await open(t, dist, waiting(task()));
    await toTask(page);
    // The tab says of the delivery as a whole what it always did: something of it did not work.
    await page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name: "验收 退回了", exact: true }).waitFor({ timeout: 5_000 });
    const found = await table(page);
    await split(found);
    assert.deepEqual(await heads(found), ["合并前", "合并后"]);
    await found.getByRole("button", { name: "前面还有 2 次" }).waitFor({ timeout: 2_000 });
    // What was not looked at once merged is not ticked by what was seen before it.
    assert.deepEqual(await marks(found), [["passed", "passed"], ["passed", "failed"], ["passed", "untried"]]);
    await row(found, 2).getByText("tester：合并后第 2 条不对", { exact: true }).waitFor({ timeout: 2_000 });
    await row(found, 3).getByText("合并前 · tester：合并前看到第 3 条对了", { exact: true }).waitFor({ timeout: 2_000 });
    assert.equal(await found.getByText("上线前", { exact: false }).count(), 0);
    // The one before the merge is pressed to be read; only it is marked as pressed.
    const sooner = row(found, 2).getByRole("button", { name: "合并前，过了，看看到了什么" });
    const later = row(found, 2).getByRole("button", { name: "合并后，没过，看原因" });
    await sooner.click();
    await row(found, 2).getByText("合并前 · tester：合并前看到第 2 条对了", { exact: true }).waitFor({ timeout: 2_000 });
    assert.deepEqual([await sooner.getAttribute("aria-pressed"), await later.getAttribute("aria-pressed")], ["true", "false"]);
    await later.click();
    await row(found, 2).getByText("tester：合并后第 2 条不对", { exact: true }).waitFor({ timeout: 2_000 });
    assert.deepEqual([await sooner.getAttribute("aria-pressed"), await later.getAttribute("aria-pressed")], ["false", "true"]);
  });

  await t.test("what is being read stays when the look after the merge arrives", async t => {
    const { page } = await open(t, dist, waiting(task({ observations: [...earlier, before] })));
    await toTask(page);
    const found = await table(page);
    assert.deepEqual(await heads(found), ["第 1 次", "第 2 次", "第 3 次"]);
    await row(found, 2).getByRole("button", { name: "第 1 次，没过，看原因" }).click();
    await row(found, 3).getByRole("button", { name: "第 3 次，过了，看看到了什么" }).click();
    await push(page, resource, read(task()));
    await page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name: /^验收/ }).click();
    await split(found);
    assert.deepEqual(await heads(found), ["第 1 次", "合并前", "合并后"]);
    await found.getByRole("button", { name: "前面还有 1 次" }).waitFor({ timeout: 2_000 });
    await row(found, 2).getByText("第 1 次 · tester：第 1 回看到的", { exact: true }).waitFor({ timeout: 2_000 });
    assert.equal(await row(found, 3).getByRole("button", { name: "合并前，过了，看看到了什么" }).getAttribute("aria-pressed"), "true");
  });

  await t.test("nobody looked once merged, or when it was merged is not known: the columns stay a time each", async t => {
    const scenes = {
      "not looked at": waiting(task({ observations: [...earlier, before] })),
      "no time on record": waiting(task(), [pull(12, address, "merged", null)]),
      "not merged": waiting(task(), [pull(12, address, "open", null)]),
      "not read": waiting(task(), []),
      "another repository's": waiting(task({ deliveries: [first, again, { ...last, artifactRef: "https://code.example/c/d/pull/12" }] })),
      "an address that names no repository": waiting(task({ deliveries: [first, again, { ...last, artifactRef: "https://code.example/c/d/e/pull/12" }] })),
      // Seen not to work once merged, but not condition by condition: it fills no cell, so there is no second column to say "not tried" of it.
      "looked at as a whole only": waiting(task({ observations: [...earlier, before, { ...after, conditionReview: undefined }] })),
      // And seen only as a whole before the merge: the first column would say "not tried" of what was.
      "looked at as a whole only, before the merge": waiting(task({ observations: [...earlier, { ...before, conditionReview: undefined }, after] })),
      // Handed in again after the merge: before the merge there was no such delivery to try.
      "handed in after the merge": waiting(task({ deliveries: [first, again, { ...last, createdAt: at(15) }] })),
    };
    for (const [name, set] of Object.entries(scenes)) {
      const { page } = await open(t, dist, set);
      await toTask(page);
      assert.deepEqual(await heads(await table(page)), ["第 1 次", "第 2 次", "第 3 次"], name);
    }
  });

  await t.test("two pull requests: both merged before it splits, at the later of the two", async t => {
    const two = { ...last, parts: [{ kind: "pull_request", name: "第二个", artifactRef: other, artifactRevision: "1" }] };
    const made = (observations: unknown[]) => task({ deliveries: [first, again, two], observations });
    const half = await open(t, dist, waiting(made([...earlier, before, after]), [...merged, pull(13, other, "open", null)]));
    await toTask(half.page);
    assert.deepEqual(await heads(await table(half.page)), ["第 1 次", "第 2 次", "第 3 次"]);

    const both = [...merged, pull(13, other, "merged", at(30))];
    const { page } = await open(t, dist, waiting(made([...earlier, before, after]), both));
    await toTask(page);
    const found = await table(page);
    // Looked at between the two merges: not yet after it.
    assert.deepEqual(await heads(found), ["第 1 次", "第 2 次", "第 3 次"]);
    await push(page, resource, read(made([...earlier, before, after, tried(605, two.id, 35, [["passed"], ["passed"], ["passed"]])])));
    await page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name: /^验收/ }).click();
    await split(found);
    assert.deepEqual(await marks(found), [["passed", "passed"], ["failed", "passed"], ["passed", "passed"]]);
  });

  await t.test("in a narrow window both columns stay, whole", async t => {
    const { page } = await open(t, dist, waiting(task()));
    await page.setViewportSize({ width: 900, height: 800 });
    await toTask(page);
    const found = await table(page);
    await split(found);
    for (const name of ["合并前", "合并后"]) {
      const head = found.getByRole("columnheader", { name });
      assert.ok(await head.isVisible(), name);
      assert.ok(await head.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().height < 24), name);
    }
  });

  await t.test("merged days ago and not used: the step says so, and not once somebody has used it", async t => {
    const DAY = 24 * 60;
    const use = (plan: unknown, records: unknown[] = []) => task({ observations: [before],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(12) }, liveUse: { plan, records } } });
    const step = async (made: unknown, clock: string, pulls: unknown[] = merged) => {
      const { page } = await open(t, dist, waiting(made, pulls, clock));
      await toTask(page);
      const found = page.getByRole("list", { name: "走到哪一步" }).getByRole("listitem").filter({ hasText: "真用过" });
      await found.waitFor({ timeout: 5_000 });
      return (await found.innerText()).replace(/\s+/g, "");
    };
    const lead = { by: uuid(101), where: "下一次对账" }, days = at(10 + 3 * DAY + 5);
    assert.match(await step(use(lead), days), /等统筹用，合了3天$/);
    assert.match(await step(use(null), days), /还没约谁用，合了3天$/);
    assert.doesNotMatch(await step(use(lead, [{ deliveryId: last.id, result: "bad", seen: "不对", usedAt: at(20), actorId: uuid(101) }]), days), /合了/);
    // Not a day yet, or no time on record: as it was.
    assert.match(await step(use(lead), at(10 + 5 * 60)), /等统筹用，4小时$/);
    assert.match(await step(use(lead), days, [pull(12, address, "merged", null)]), /等统筹用，3天$/);
  });

  // Handed over to be used, the trying counts as done whatever it found: what did not pass is still said.
  const use = { boundary: "used", met: false, handedOver: { handedOverAt: at(12) }, liveUse: { plan: { by: uuid(101), where: "下一次对账" }, records: [] } };

  await t.test("handed over, a condition that did not pass is counted on the tab, ahead of one that could not be looked at", async t => {
    const tab = async (observations: unknown[], name: string) => {
      const { page } = await open(t, dist, waiting(task({ observations, completion: use })));
      await toTask(page);
      const found = page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name, exact: true });
      await found.waitFor({ timeout: 5_000 });
      return found;
    };
    const failed = await tab([...earlier, before, after], "验收 1 条没过");
    assert.equal(await failed.locator(".bg-destructive").count(), 1);
    const both = tried(606, last.id, 22, [["passed"], ["failed", "不对"], ["notChecked", "还没换上"]]);
    await tab([...earlier, { ...both, result: "used" }], "验收 1 条没过");
    const unseen = tried(607, last.id, 22, [["passed"], ["passed"], ["notChecked", "还没换上"]]);
    const yellow = await tab([...earlier, { ...unseen, result: "used" }], "验收 1 条没看成");
    assert.equal(await yellow.locator(".bg-destructive").count(), 0);
  });

  await t.test("among the records, one looked at condition by condition says which did not pass: three by name, and how many", async t => {
    const named = ["甲页打开", "乙页打开", "丙页打开", "丁页打开", "戊页打开"], lines = acceptanceConditions(renderAcceptance(named.map(how => ({ how, expect: "能看" })), undefined));
    const record = (n: number, reason: string, result: string, failed: string[] | null) => ({ ...tried(n, last.id, n - 600, []), reason, evidence: reason, result,
      conditionReview: failed === null ? undefined : { taskRevisionId: "rev", results: [...failed.map((condition, index) => ({ number: index + 1, condition, result: "failed", reason: "不对" })),
        { number: 9, condition: "别的那一条", result: "passed" }] } });
    const { page } = await open(t, dist, waiting(task({ observations: [
      record(611, "整个看了一眼，不行", "failed", null),
      record(612, "条条都过", "used", []),
      // Kept in words the Task no longer has, and in words written free: each says itself.
      record(613, "两条不行", "failed", [lines[0]!, "怎么试：改写前的那一条；应该看到：能看", "手写的一整句"]),
      record(614, "大半不行", "failed", lines),
    ] })));
    await toTask(page);
    await page.getByRole("tab", { name: "记录", exact: true }).click();
    const records = page.getByRole("list", { name: "记录" });
    await records.getByText("大半不行", { exact: true }).waitFor({ timeout: 5_000 });
    const under = async (why: string) => {
      const line = records.getByRole("listitem").filter({ hasText: why });
      return await line.getByRole("img", { name: "没过" }).count() ? (await line.locator("p").last().innerText()).trim() : null;
    };
    assert.equal(await under("大半不行"), "甲页打开、乙页打开、丙页打开 等 5 条");
    assert.equal(await under("两条不行"), "甲页打开、改写前的那一条、手写的一整句");
    assert.equal(await under("条条都过"), null);
    assert.equal(await under("整个看了一眼，不行"), null);
  });

  await t.test("what a step says, cut off in a narrow window, is all there for the pointer resting on it", async t => {
    const made = task({ observations: [before], completion: { ...use, pullRequest: 12 } });
    const { page } = await open(t, dist, waiting(made, merged, at(10 + 3 * 24 * 60 + 5)));
    await page.setViewportSize({ width: 900, height: 800 });
    await toTask(page);
    const words = page.getByRole("list", { name: "走到哪一步" }).getByTitle("等统筹用，合了 3 天", { exact: true });
    await words.waitFor({ timeout: 5_000 });
    assert.ok(await words.evaluate((element: HTMLElement) => element.scrollWidth > element.clientWidth), "cut off in this window");
  });
});
