import assert from "node:assert/strict";
import { test } from "node:test";
import { awaitsOf } from "../src/renderer/pages/today/awaits";
import type { GoalMapTask } from "../src/shared/goal-map";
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
