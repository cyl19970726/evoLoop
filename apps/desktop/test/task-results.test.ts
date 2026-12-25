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
  assert.deepEqual(cells(table), [["passed", "passed", "passed"], ["failed", "failed", "passed"], ["passed", "passed", "untried"]]);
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
  assert.deepEqual(cells(table), [["passed"], ["failed"], ["untried"]]);
  assert.deepEqual(table.rows.map(row => row.seen && [row.seen.words, row.seen.by, row.seen.mark]),
    [["对上了", "me", "passed"], ["清除键太小", "me", "failed"], ["还没换上", "other", "untried"]]);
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
