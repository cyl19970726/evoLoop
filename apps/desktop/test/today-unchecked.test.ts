import assert from "node:assert/strict";
import test from "node:test";
import type { Facts } from "../src/renderer/pages/task/model";
import { uncheckedOut } from "../src/renderer/pages/today/unchecked";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 8, minute)).toISOString();
type Said = [number: number, result: "passed" | "failed" | "notChecked", seen?: string];
const conditions = ["打得开", "金额对得上"];
/** One record of the delivery that stands, written at this minute. */
const looked = (minute: number, ...results: Said[]) => ({ id: `o${minute}`, deliveryId: "d", observer: "tester", createdAt: at(minute),
  conditionReview: { results: results.map(([number, result, seen]) => ({ number, result, condition: conditions[number - 1], ...seen ? { seen } : {}, ...result === "failed" ? { reason: "不对" } : {} })) } });
/** Handed over at minute 10. */
const task = (observations: unknown[], handedOver: unknown = { handedOverAt: at(10) }) => ({
  task: { id: "t", state: "done", currentRevisionId: "rev" }, revision: { id: "rev", acceptance: conditions.map((words, n) => `${n + 1}. ${words}`).join("\n") }, proposal: null,
  deliveries: [{ id: "d", taskRevisionId: "rev", technicalResult: "passed", createdAt: at(1) }], observations, closures: [], completion: { handedOver } }) as unknown as Facts;

test("what could not be looked at counts, before it was out or since, and only while nobody has seen it", () => {
  assert.equal(uncheckedOut(task([looked(12, [1, "notChecked", "苹果手机上没看成"])])), "苹果手机上没看成");
  // Left unlooked at before it was out and by nobody since, or not out at all: the dot stands on the Task's page, so it does here.
  assert.equal(uncheckedOut(task([looked(5, [1, "notChecked", "要合了才看得到"])])), "要合了才看得到");
  assert.equal(uncheckedOut(task([looked(12, [1, "notChecked", "手边没有"])], null)), "手边没有");
  assert.equal(uncheckedOut(task([looked(12, [1, "notChecked", "手边没有"]), looked(20, [1, "passed", "后来看到了"])])), null);
  assert.equal(uncheckedOut(task([looked(12, [1, "notChecked", "手边没有"]), looked(20, [1, "failed"])])), null);
  // Said to pass, then somebody else could not look: that takes nothing back.
  assert.equal(uncheckedOut(task([looked(12, [1, "passed", "看到了"]), looked(20, [1, "notChecked", "手边没有"])])), null);
});

test("of several left unlooked at, the last written is said; with no words of it, that there is one", () => {
  assert.equal(uncheckedOut(task([looked(12, [2, "notChecked", "金额没核"]), looked(20, [1, "notChecked", "手机上没开过"])])), "手机上没开过");
  assert.equal(uncheckedOut(task([looked(12, [1, "notChecked"])])), "有一条没看成");
});

// With items, a record keeps the whole line the service makes of one: that case is in the browser test, which may lay it out with the service's hand.
test("items written and no numbered line in what counts as done: nothing is said to be left, and nothing breaks", () => {
  const detail = { task: { id: "t", state: "done", currentRevisionId: "rev" }, revision: { id: "rev", acceptance: "" }, proposal: { acceptanceItems: [{ how: "导出一份", expect: "对得上" }] },
    deliveries: [{ id: "d", taskRevisionId: "rev", technicalResult: "passed", createdAt: at(1) }],
    observations: [{ id: "o", deliveryId: "d", observer: "tester", createdAt: at(12), conditionReview: { results: [{ number: 1, result: "notChecked", condition: "导出一份", seen: "手边没有电脑" }] } }],
    closures: [], completion: { handedOver: { handedOverAt: at(10) } } } as unknown as Facts;
  assert.equal(uncheckedOut(detail), null);
});
