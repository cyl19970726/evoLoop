import assert from "node:assert/strict";
import test from "node:test";
import { deliveryOf, sentBackNow } from "../src/renderer/pages/task/model";
import { resultsOf } from "../src/renderer/pages/task/results";

const at = (hour: number) => `2026-01-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
const conditions = ["甲", "乙", "丙"];
const delivery = (id: string, hour: number, more: object = {}) => ({ id, taskRevisionId: "r1", technicalResult: "passed", createdAt: at(hour), ...more });
type Result = "passed" | "failed" | "notChecked";
type One = Result | { result: Result; seen?: string; reason?: string; condition?: string; number?: number };
/** One record of a delivery: a result for each condition, in order unless it says otherwise. */
const tried = (of: string, hour: number, results: One[], observer = "me") => ({ deliveryId: of, observer, createdAt: at(hour), result: "notUsed",
  conditionReview: { results: results.map((one, index) => {
    const said = typeof one === "string" ? { result: one } : one;
    return { number: index + 1, condition: conditions[index], ...said.result === "failed" ? { reason: "不是这样" } : {}, ...said };
  }) } });
const facts = (more: { state?: string; [key: string]: unknown } = {}) => {
  const { state = "in_progress", ...rest } = more;
  return { task: { state }, revision: { id: "r1" }, deliveries: [delivery("d1", 1)], observations: [], closures: [], ...rest } as never;
};
const cells = (table: ReturnType<typeof resultsOf>) => table.rows.map(row => row.cells);

test("a column for each delivery that was tried, and each cell by what was last said to pass or not", () => {
  const table = resultsOf(facts({ deliveries: [delivery("d3", 5), delivery("d1", 1), delivery("d2", 3)], observations: [
    tried("d1", 2, ["passed", "failed", "passed"]), tried("d2", 4, ["passed", "failed", "passed"], "other"), tried("d3", 6, ["passed", "passed", "notChecked"])] }), conditions);
  assert.deepEqual(table.columns.map(column => [column.deliveryId, column.current]), [["d1", false], ["d2", false], ["d3", true]]);
  assert.deepEqual(cells(table), [["passed", "passed", "passed"], ["failed", "failed", "passed"], ["passed", "passed", "unseen"]]);
  assert.equal(table.passed, 2);
});

test("delivered again and not tried: a column of its own, all not tried; one whose check failed has none", () => {
  const again = resultsOf(facts({ deliveries: [delivery("d1", 1), delivery("d2", 3)], observations: [tried("d1", 2, ["passed", "passed", "passed"])] }), conditions);
  assert.deepEqual(cells(again), [["passed", "untried"], ["passed", "untried"], ["passed", "untried"]]);
  assert.equal(again.passed, 0);
  const broken = resultsOf(facts({ deliveries: [delivery("d1", 1), delivery("d2", 3, { technicalResult: "failed" })], observations: [tried("d1", 2, ["passed", "passed", "passed"])] }), conditions);
  assert.deepEqual(broken.columns.map(column => column.deliveryId), ["d1"]);
  assert.equal(broken.passed, 0);
  // Reopened and not delivered again: what was tried stays, and none of it is of now.
  const reopened = resultsOf(facts({ revision: { id: "r2" }, observations: [tried("d1", 2, ["passed", "passed", "passed"])] }), conditions);
  assert.deepEqual(reopened.columns.map(column => column.current), [false]);
  assert.equal(reopened.passed, 0);
});

test("what was said goes with the words of its condition, not with its number", () => {
  const before = tried("d1", 2, [{ result: "passed", seen: "看到甲了" }, { result: "failed", seen: "乙不对" }, { result: "passed", seen: "丙好" }]);
  // Changing a condition writes the Task anew, so the delivery is no longer of the Task as it stands.
  const table = resultsOf(facts({ revision: { id: "r2" }, observations: [before] }), ["丙", "乙改过了", "甲"]);
  // Moved: found where it is now. Changed: nothing of the old one hangs on it.
  assert.deepEqual(cells(table), [["passed"], [null], ["passed"]]);
  assert.deepEqual(table.rows.map(row => row.seen?.words ?? null), ["丙好", null, "看到甲了"]);
  // Written as entries, the service keeps the whole sentence.
  const whole = "怎么试：导出一份；应该看到：对得上";
  const written = resultsOf(facts({ observations: [tried("d1", 2, [{ result: "passed", condition: whole }])] }), [whole]);
  assert.deepEqual(cells(written), [["passed"]]);
});

test("the tick and the words are of the same record", () => {
  const table = resultsOf(facts({ observations: [
    tried("d1", 2, [{ result: "passed", seen: "对上了" }, { result: "failed", reason: "清除键太小" }, "notChecked"]),
    tried("d1", 3, [{ result: "notChecked", seen: "没法再核" }, "notChecked", { result: "notChecked", seen: "还没换上" }], "other")] }), conditions);
  assert.deepEqual(cells(table), [["passed"], ["failed"], ["unseen"]]);
  assert.deepEqual(table.rows.map(row => row.seen && [row.seen.words, row.seen.by, row.seen.mark]),
    [["对上了", "me", "passed"], ["清除键太小", "me", "failed"], ["还没换上", "other", "unseen"]]);
});

test("the latest column that has words speaks for the row", () => {
  const table = resultsOf(facts({ deliveries: [delivery("d1", 1), delivery("d2", 3)], observations: [
    tried("d1", 2, [{ result: "failed", reason: "第一次漏了" }, "passed", "passed"]), tried("d2", 4, ["passed", { result: "passed", seen: "这次对了" }, "passed"])] }), conditions);
  assert.deepEqual(table.rows.map(row => row.seen && [row.seen.column, row.seen.words]), [[0, "第一次漏了"], [1, "这次对了"], null]);
});

test("a closed Task still finds the delivery it was closed on", () => {
  const closed = facts({ state: "done", revision: { id: "r2" }, deliveries: [delivery("d1", 1), delivery("d2", 3)],
    closures: [{ id: "c1", deliveryId: "d2", createdAt: at(5) }, { id: "c0", deliveryId: "d1", createdAt: at(2) }] });
  assert.equal(deliveryOf(closed)?.id, "d2");
  // Not closed: as before, the delivery of the Task as it is written now.
  assert.equal(deliveryOf(facts({ revision: { id: "r2" }, closures: [{ id: "c1", deliveryId: "d1", createdAt: at(2) }] })), null);
  assert.equal(deliveryOf(facts())?.id, "d1");
});

test("recorded, but not condition by condition: no column says it was never tried", () => {
  const plain = { deliveryId: "d1", observer: "me", createdAt: at(2), result: "used" };
  assert.deepEqual(resultsOf(facts({ observations: [plain] }), conditions).columns, []);
});

test("sent back only when somebody answered so of this delivery", () => {
  const used = (of: string, result: string, hour: number) => ({ deliveryId: of, result, createdAt: at(hour) });
  // A check that failed, or a run that broke off, is nobody's answer.
  assert.equal(sentBackNow(facts({ deliveries: [delivery("d1", 1, { technicalResult: "failed" })] })), false);
  assert.equal(sentBackNow(facts({ observations: [tried("d1", 2, ["failed", "passed", "passed"])] })), true);
  assert.equal(sentBackNow(facts({ completion: { liveUse: { records: [used("d1", "bad", 3)] } } })), true);
  assert.equal(sentBackNow(facts({ completion: { liveUse: { records: [used("d1", "bad", 3), used("d1", "good", 4)] } } })), false);
  assert.equal(sentBackNow(facts({ completion: { liveUse: { records: [used("d0", "bad", 3)] } } })), false);
});

/** Handed over at hour 10. */
const gone = (observations: unknown[], handedOver: unknown = { handedOverAt: at(10) }) => resultsOf(facts({ completion: { handedOver }, observations }), conditions);
const dots = (table: ReturnType<typeof resultsOf>) => table.rows.map(row => row.dot);
const saw = (result: Result, seen?: string) => ({ result, ...seen ? { seen } : {} });

test("once out, the last to say pass or not since decides, and one who could not look afterwards takes nothing back", () => {
  const table = gone([tried("d1", 2, ["passed", "passed", "notChecked"]), tried("d1", 12, ["failed", saw("passed", "后来看到了"), "passed"]), tried("d1", 13, ["notChecked", "notChecked", "notChecked"], "other")]);
  assert.deepEqual(cells(table), [["failed"], ["passed"], ["passed"]]);
  assert.deepEqual(dots(table), [null, null, null]);
});

test("once out, only said not to be seen: it is not seen, with the last words of it, and what had been seen until then", () => {
  const table = gone([tried("d1", 2, [saw("passed", "看到了"), "notChecked", "passed"]), tried("d1", 12, [saw("notChecked", "手边没有"), "notChecked", "passed"], "other"),
    tried("d1", 13, [saw("notChecked", "手机上没开过"), "notChecked", "passed"], "third")]);
  assert.deepEqual(cells(table), [["unseen"], ["unseen"], ["passed"]]);
  assert.deepEqual(dots(table), [{ at: at(13), words: "手机上没开过", before: { words: "看到了", by: "me", result: "passed" } }, { at: at(13), words: "", before: null }, null]);
  // It stands under its condition with no words of why as well.
  assert.deepEqual(table.rows[1]!.seen, { column: 0, words: "", by: "third", mark: "unseen" });
  assert.deepEqual([table.passed, table.unseen], [1, 2]);
});

test("what had not passed until it went out is not told as seen: it is kept as not passed, with why", () => {
  const table = gone([tried("d1", 2, ["failed", { result: "failed", seen: "金额换行了" }, "passed"]), tried("d1", 12, ["notChecked", "notChecked", "passed"], "other")]);
  assert.deepEqual(dots(table).map(dot => dot?.before), [{ words: "不是这样", by: "me", result: "failed" }, { words: "金额换行了", by: "me", result: "failed" }, undefined]);
});

test("nobody since, or not out yet: as it was, with the dot where nobody has ever seen it", () => {
  const before = [tried("d1", 2, ["passed", "notChecked", "passed"]), tried("d1", 3, ["notChecked", "notChecked", "failed"], "other")];
  for (const table of [gone(before), gone(before, null)]) {
    assert.deepEqual(cells(table), [["passed"], ["unseen"], ["failed"]]);
    assert.deepEqual(dots(table), [null, { at: at(3), words: "", before: null }, null]);
    assert.equal(table.unseen, 1);
  }
});

test("only the delivery that stands: what could not be looked at of an earlier one is neither counted nor said to be left", () => {
  const table = resultsOf(facts({ deliveries: [delivery("d1", 1), delivery("d2", 3)], completion: { handedOver: { handedOverAt: at(10) } },
    observations: [tried("d2", 4, ["passed", "passed", "passed"]), tried("d1", 12, ["notChecked", "notChecked", "notChecked"])] }), conditions);
  assert.deepEqual(dots(table), [null, null, null]);
  assert.deepEqual([table.passed, table.unseen], [3, 0]);
  assert.deepEqual(table.rows[0]!.said, [null, null]);
});

test("once out, what was found before and what was found after are kept apart, when it was looked at on both sides", () => {
  const out = { completion: { handedOver: { handedOverAt: at(4) } } };
  const before = tried("d1", 2, [{ result: "passed", seen: "合并前对" }, { result: "failed", reason: "合并前不对" }, { result: "passed", seen: "丙好" }]);
  const after = tried("d1", 6, [{ result: "passed", seen: "线上也对" }, { result: "passed", seen: "改好了" }, "notChecked"], "other");
  const table = resultsOf(facts({ ...out, observations: [before, after] }), conditions);
  assert.deepEqual(table.phases?.map(row => [row.before && [row.before.mark, row.before.words], row.after && [row.after.mark, row.after.words]]), [
    [["passed", "合并前对"], ["passed", "线上也对"]], [["failed", "合并前不对"], ["passed", "改好了"]], [["passed", "丙好"], ["unseen", ""]]]);
  // The one column everything else reads by is as it was.
  assert.deepEqual(cells(table), [["passed"], ["passed"], ["unseen"]]);
  // A condition nobody looked at on one side has nothing in that side's place.
  const part = resultsOf(facts({ ...out, observations: [before, tried("d1", 6, ["passed"])] }), conditions);
  assert.deepEqual(part.phases?.map(row => row.after?.mark ?? null), ["passed", null, null]);
  // Looked at on one side only, or never out: one column, as before.
  for (const only of [{ ...out, observations: [before] }, { ...out, observations: [after] }, { observations: [before, after] }]) assert.equal(resultsOf(facts(only), conditions).phases, null);
});
