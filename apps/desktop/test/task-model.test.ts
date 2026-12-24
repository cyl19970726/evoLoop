import assert from "node:assert/strict";
import test from "node:test";
import { observationOf } from "../src/renderer/pages/task/judge";
import { phaseOf, placesOf, stepsOf, unwritten } from "../src/renderer/pages/task/model";

const at = (day: number) => `2026-01-0${day}T08:00:00.000Z`;
const items = [{ how: "打开一张单子", expect: "说明在步骤上面" }, { how: "看默认说明", expect: "一看就懂" }, { how: "换一张单子", expect: "说明跟着换" }];
const delivery = (more: object = {}) => ({ id: "d1", taskRevisionId: "r1", technicalResult: "passed", createdAt: at(3), ...more });
const facts = (more: { state?: string; [key: string]: unknown } = {}) => {
  const { state = "in_progress", ...rest } = more;
  return { task: { state, owner: "role-dev" }, revision: { id: "r1", createdAt: at(1), acceptance: "1. 甲\n2. 乙\n3. 丙" },
    proposal: { consumer: "me", acceptanceMode: "human_required", acceptanceItems: items }, deliveries: [delivery()], observations: [], closures: [], ...rest } as never;
};
const seen = (results: string[], more: { createdAt?: string; result?: string; observer?: string } = {}) => ({ deliveryId: "d1", observer: "me", createdAt: at(4), result: "notUsed", ...more,
  conditionReview: { results: results.map((result, index) => ({ number: index + 1, result, ...result === "failed" ? { reason: "不是这样" } : {} })) } });
const name = (id: string) => ({ me: "你", "role-dev": "开发" })[id] ?? id;

test("which of the four times a Task is at", () => {
  assert.equal(phaseOf(facts({ state: "todo", deliveries: [] }), "me"), "draft");
  assert.equal(phaseOf(facts({ deliveries: [] }), "me"), "doing");
  assert.equal(phaseOf(facts(), "me"), "review");
  // Waiting for somebody else is not mine to look at.
  assert.equal(phaseOf(facts(), "someone"), "doing");
  assert.equal(phaseOf(facts({ proposal: { consumer: "me", acceptanceMode: "independent_agent" } }), "me"), "doing");
  assert.equal(phaseOf(facts({ deliveries: [delivery({ technicalResult: "failed" })] }), "me"), "doing");
  // A delivery of the Task as it was before is not waiting any more.
  assert.equal(phaseOf(facts({ deliveries: [delivery({ taskRevisionId: "r0" })] }), "me"), "doing");
  assert.equal(phaseOf(facts({ state: "done" }), "me"), "done");
  assert.equal(phaseOf(facts({ completion: { handedOver: { handedOverAt: at(4) } } }), "me"), "done");
  assert.equal(phaseOf(facts({ state: "cancelled" }), "me"), "cancelled");
});

test("it waits while places are left, and stops waiting once sent back or accepted", () => {
  assert.equal(phaseOf(facts({ observations: [seen(["passed", "notChecked", "notChecked"])] }), "me"), "review");
  assert.equal(phaseOf(facts({ observations: [seen(["passed", "failed", "notChecked"], { result: "failed" })] }), "me"), "doing");
  assert.equal(phaseOf(facts({ observations: [seen(["passed", "passed", "passed"], { result: "used" })] }), "me"), "doing");
});

test("each place keeps what was last said of it, and an unchecked record takes nothing back", () => {
  const places = placesOf(facts({ observations: [seen(["passed", "notChecked", "notChecked"]), seen(["notChecked", "failed", "notChecked"], { createdAt: at(5) }),
    seen(["failed", "failed", "failed"], { observer: "someone", createdAt: at(6) })] }), "me");
  assert.deepEqual(places.map(place => [place.how, place.expect, place.mine, place.said]), [
    ["打开一张单子", "说明在步骤上面", "passed", null], ["看默认说明", "一看就懂", "failed", "不是这样"], ["换一张单子", "说明跟着换", null, null]]);
  // Written as free text: its conditions are what there is to try.
  assert.deepEqual(placesOf(facts({ proposal: { consumer: "me" } }), "me").map(place => [place.how, place.expect]), [["甲", null], ["乙", null], ["丙", null]]);
});

test("what still lacks a side before it can start", () => {
  assert.deepEqual(unwritten(facts({ proposal: { acceptanceItems: [{ how: "试", expect: "见" }, { how: "再试" }, { expect: "见到" }] } })),
    [{ number: 2, missing: "expect" }, { number: 3, missing: "how" }]);
});

test("the five steps say only what is stored, and drop the ones this work does not go through", () => {
  const short = (detail: never) => stepsOf(detail, "me", name).map(step => `${step.name}/${step.state}/${step.note}`);
  assert.deepEqual(short(facts({ state: "todo", deliveries: [], proposal: { consumer: "me", acceptanceItems: [{ how: "试" }] } })),
    ["写清/now/还差 1 样", "做/ahead/开发", "试/ahead/你"]);
  assert.deepEqual(short(facts()), ["写清/done/", "做/done/", "试/now/等你看"]);
  assert.deepEqual(short(facts({ observations: [seen(["failed", "notChecked", "notChecked"], { result: "failed" })] })), ["写清/done/", "做/now/开发要改", "试/ahead/你"]);
  assert.deepEqual(short(facts({ completion: { boundary: "used", pullRequest: 12, fact: { state: "not_merged" } } })),
    ["写清/done/", "做/done/PR 12", "试/now/等你看", "上线/ahead/", "真用过/ahead/"]);
  assert.deepEqual(short(facts({ completion: { boundary: "used", pullRequest: 12, fact: { state: "merged" }, handedOver: { handedOverAt: at(5) }, liveUse: { plan: { by: "me" }, records: [] } } })),
    ["写清/done/", "做/done/PR 12", "试/done/你", "上线/done/", "真用过/now/等你用"]);
});

test("the marks go out as one record: all seen accepts, something wrong sends back with the words, anything less sends nothing back", () => {
  const detail = { task: { id: "t", version: 3, currentRevisionId: "r1" }, proposal: { acceptanceMode: "human_required" } } as never;
  const three = placesOf(facts(), "me");
  const of = (places: typeof three, said: Array<[number, string | null]>) => {
    const record = observationOf(detail, { id: "d1" }, places, "me", said.map(([number, wrong]) => ({ number, wrong })));
    return { result: record.result, reason: record.reason, results: record.conditionResults?.map(item => item.result), baseline: record.acceptanceBaseline };
  };
  const baseline = { taskRevisionId: "r1", expectedVersion: 3 };
  assert.deepEqual(of(three, [[1, null], [2, null], [3, null]]), { result: "used", reason: "3 处都看到了", results: ["passed", "passed", "passed"], baseline });
  assert.deepEqual(of(three, [[1, null], [2, "没跟着换\n还是旧的"], [3, "按钮没了"]]),
    { result: "failed", reason: "第 2 处：没跟着换 还是旧的；第 3 处：按钮没了", results: ["passed", "failed", "failed"], baseline });
  // Something wrong sent before the rest was looked at.
  assert.deepEqual(of(three, [[2, "不对"]]).results, ["notChecked", "failed", "notChecked"]);
  // Seen earlier and recorded, the last one now: that completes it.
  const recorded = placesOf(facts({ observations: [seen(["passed", "passed", "notChecked"])] }), "me");
  assert.deepEqual([of(recorded, [[3, null]]).result, of(recorded, [[3, null]]).results], ["used", ["passed", "passed", "passed"]]);
  // One of them was wrong: seeing the others never turns the whole into an acceptance.
  const wrong = placesOf(facts({ observations: [seen(["failed", "notChecked", "notChecked"], { result: "failed" })] }), "me");
  assert.deepEqual([of(wrong, [[2, null], [3, null]]).result, of(wrong, [[2, null], [3, null]]).results], ["notUsed", ["notChecked", "passed", "passed"]]);
  // Nothing written to try.
  assert.deepEqual(of([], [[0, null]]), { result: "used", reason: "看到了", results: undefined, baseline });
  assert.equal(of([], [[0, "打不开"]]).reason, "打不开");
});
