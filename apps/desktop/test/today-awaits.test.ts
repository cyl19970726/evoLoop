import assert from "node:assert/strict";
import { test } from "node:test";
import { awaitsOf, nextStep } from "../src/renderer/pages/today/awaits";
import type { GoalMapTask } from "../src/shared/goal-map";
import { LEAD } from "../src/shared/steps";
import type { StandsAt } from "../src/shared/steps";

const standing = (more: Partial<GoalMapTask> = {}): GoalMapTask => ({ id: "t", title: "t", goalId: null, stageId: null, place: "waiting_other", since: null,
  waitingOn: "开发甲", waitingTaskId: null, owner: null, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null, ...more });
/** As the line of 今天 reads. */
const said = (at: Partial<StandsAt>, more: Partial<GoalMapTask> = {}): string => {
  const words = awaitsOf({ id: "t", title: "t", owner: null, state: "in_progress", at: { step: "做", waits: "again", since: null, by: "s", from: null, back: false, ...at } }, standing(more), () => undefined);
  return words.before + (words.name ?? "") + words.after;
};

test("what was sent back is to be made again, unless something else has to happen first", () => {
  assert.equal(said({ waits: "again", back: true }, { place: "rework" }), "等开发甲重做");
  assert.equal(said({ waits: "held", back: true }, { place: "rework" }), "停在队里");
  assert.equal(said({ waits: "check", back: true }, { place: "rework" }), "等开发甲核对");
  assert.equal(said({ waits: "unsure", back: true }, { place: "rework" }), "说不准做没做完");
  assert.equal(said({ waits: "take", back: true, person: true }, { place: "rework" }), "等开发甲接");
});

test("another Task that is waited for is named as the goal map has it where the map does not hold that Task", () => {
  assert.equal(said({ waits: "task", task: { id: "o", title: null, over: null } }, { waitingTaskId: "o", waitingOn: "导出带上备注" }), "等“导出带上备注”");
});

test("what comes next of one left alone is said only where it can be said without guessing", () => {
  const at = (more: Partial<StandsAt> = {}): StandsAt => ({ step: "做", waits: "work", since: null, by: "s", from: null, back: false, ...more });
  const next = (waits: StandsAt["waits"], who: string | null, more: Partial<StandsAt> = {}, checks = 3, releases = true, after = "",
    other: Parameters<typeof nextStep>[4] = {}) => nextStep({ before: "", name: who, after, waits }, at({ waits, ...more }), checks, releases, other);
  assert.equal(next("try", "独立体验"), "独立体验照下面 3 条试一遍，都过了就上线");
  assert.equal(next("try", "独立体验", {}, 0, false), "独立体验试一遍");
  assert.equal(next("release", "统筹"), "统筹上线");
  assert.equal(next("close", "统筹"), "统筹关掉");
  assert.equal(next("assign", "统筹"), "统筹派给做的人");
  assert.equal(next("turn", "开发甲"), "开发甲接着做");
  // Sent back: made again, whatever its row says it waits for.
  assert.equal(next("work", "开发甲", { back: true }, 3, true, "重做"), "开发甲重做");
  // What could not be told to be done, or be read at all, is not guessed at.
  assert.equal(next("again", "开发甲", { why: "unsound" }), null);
  assert.equal(next("unsure", "开发甲"), null);
  assert.equal(next("try", null), null);
  assert.equal(next("task", "导出带上备注", { task: { id: "o", title: "导出带上备注", over: null } }), "“导出带上备注”办完以后接着做");
  assert.equal(next("task", "导出带上备注", { task: { id: "o", title: "导出带上备注", over: "cancelled" } }), null);
  // Sent back and to be given to somebody again: not said to be made by whoever gives it.
  assert.equal(next("assign", "统筹", { back: true }, 3, true, "重做"), "统筹派给做的人");
  // Only an opinion is asked; a Flow's step settled by a verdict; and one with another step of the Flow after it.
  assert.equal(next("try", "独立体验", {}, 3, true, "试", { opinion: true }), "独立体验给意见");
  const step = (state: string, verdict = false) => ({ state, verdict });
  assert.equal(next("try", "架构", {}, 3, true, "试", { flow: [step("waiting", true), step("waiting")] }), "架构给结论");
  assert.equal(next("try", "独立体验", {}, 3, true, "试", { flow: [step("waiting"), step("waiting", true)] }), "独立体验照下面 3 条试一遍");
  assert.equal(next("try", "独立体验", {}, 3, true, "试", { flow: [step("waiting")] }), "独立体验照下面 3 条试一遍，都过了就上线");
});

test("what nobody has is waited for from who gives it out, sent back or not", () => {
  for (const back of [true, false]) {
    const at = { step: "做" as const, waits: "assign" as const, since: null, by: LEAD, from: null, back };
    const awaited = awaitsOf({ id: "t", title: "t", owner: null, state: "in_progress", at }, standing({ waitingOn: "开发甲", place: back ? "rework" : "waiting_other" }), () => undefined);
    assert.equal(awaited.before + (awaited.name ?? "") + awaited.after, "等统筹派人");
    assert.equal(nextStep(awaited, at, 3, true), "统筹派给做的人");
  }
});

test("one who was not asked to try is not named for it, and a failed check is said as such", () => {
  const map = { waitingOn: "开发甲" };
  assert.equal(said({ waits: "try", misnamed: true }, map), "等别人试");
  assert.equal(said({ waits: "try", by: null }, map), "还没人试");
  assert.equal(said({ waits: "try" }, map), "等开发甲试");
  assert.equal(said({ waits: "again", why: "unsound" }, { ...map, place: "doing" }), "检查没过，等开发甲重交");
});
