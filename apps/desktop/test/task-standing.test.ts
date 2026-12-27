/** The Task's page says where a Task stands as 目标与任务 does: the service's place decides. */
import assert from "node:assert/strict";
import test from "node:test";
import { phaseOf, reworkWords, standingOf, stepsOf, type Facts } from "../src/renderer/pages/task/model";
import type { GoalMap, TaskPlace } from "../src/shared/goal-map";
import type { OfRow } from "../src/shared/steps";
import { goalMap } from "./fixture/goal-map";

const at = (minute: number) => `2026-10-01T08:${String(minute).padStart(2, "0")}:00.000Z`;
const detail = (over: { boundary?: string; precondition?: string } = {}) => ({
  task: { id: "t1", state: "in_progress", owner: "开发甲", updatedAt: at(1) },
  revision: { id: "r1", acceptance: "1. 能选日期", createdAt: at(0) },
  proposal: { consumer: "我", acceptanceMode: "human_required", ...over.precondition ? { acceptancePrecondition: over.precondition } : {} },
  deliveries: [{ id: "d1", taskRevisionId: "r1", technicalResult: "passed", createdAt: at(1) }],
  observations: [], closures: [],
  completion: over.boundary ? { boundary: over.boundary } : null,
} as unknown as Facts);
const map = (place: TaskPlace, waitingOn: string | null = null, asOf = at(2)): GoalMap => {
  // From the made-up project, so a field the contract gains is here without writing it again.
  const made = goalMap(1);
  return { ...made, asOf, tasks: [{ ...made.tasks[0]!, id: "t1", place, waitingOn, waitingTaskId: null, owner: "开发甲", forYou: place === "waiting_you", closed: false }] };
};
const seen = (facts: Facts, list: GoalMap | null) => {
  const standing = standingOf(list, facts);
  return [phaseOf(facts, "我", standing), ...stepsOf(facts, "我", id => id, null, standing, null, "Asia/Shanghai").map(step => `${step.name}:${step.state}${step.note ? `:${step.note}` : ""}`)];
};

test("the map has as rework also what nobody sent back: a Run that broke off, a check that failed, one who stands still in it. That is not called 返工", () => {
  const failed = { ...detail(), deliveries: [{ ...detail().deliveries![0]!, technicalResult: "failed" }] } as unknown as Facts, sent = { ...detail(), observations: [{ id: "o1", deliveryId: "d1", observer: "我", result: "notUsed", createdAt: at(1) }] } as unknown as Facts;
  const says = (facts: Facts, row: OfRow | null = null) => [stepsOf(facts, "我", id => id, null, standingOf(map("rework"), facts), null, "Asia/Shanghai", row).find(step => step.state === "now")!.note, reworkWords(facts, row)];
  assert.deepEqual(says(detail()), ["没做成，等重做", "没做成，等重做"]);
  assert.deepEqual(says(failed), ["检查没过，等重交", "检查没过，等重交"]);
  assert.deepEqual(says(failed, { unasked: false, back: false, undone: "停住了：连不上模型" }), ["停住了：连不上模型", "停住了：连不上模型"]);
  assert.deepEqual(says(sent, { unasked: false, back: false, undone: "停住了：连不上模型" }), ["开发甲返工", "返工"], "somebody did send it back");
});

test("the service's place decides which time it is, and what the step it stands at says", () => {
  assert.deepEqual(seen(detail(), map("waiting_you")), ["review", "写清:done", "做:done", "试:now:等你看", "真用过:ahead:我"].slice(0, 4));
  assert.deepEqual(seen({ ...detail(), observations: [{ id: "o1", deliveryId: "d1", observer: "我", result: "failed", createdAt: at(1) }] } as unknown as Facts, map("rework")), ["doing", "写清:done", "做:now:开发甲返工", "试:ahead:我"]);
  assert.deepEqual(seen(detail(), map("waiting_other", "开发乙")), ["doing", "写清:done", "做:done", "试:now:等开发乙"]);
  // Waiting for what has to happen before it can be tried: the page still says what that is.
  assert.equal(phaseOf(detail({ precondition: "published" }), "我", standingOf(map("waiting_other", "开发乙"), detail())), "review");
  // Named as the one it waits for, before it can be tried: the step still says what has to happen first.
  const early = detail({ precondition: "published" });
  assert.equal(stepsOf(early, "我", id => id, "发布", standingOf(map("waiting_you"), early), null, "Asia/Shanghai")[2]!.note, "等发布");
  assert.deepEqual(seen(detail(), map("handed_over")), ["done", "写清:done", "做:done", "试:done:我", "真用过:ahead:还没真用"]);
  assert.deepEqual(seen(detail({ boundary: "used" }), map("used")), ["done", "写清:done", "做:done", "试:done:我", "真用过:done"]);
  assert.equal(phaseOf(detail(), "我", standingOf(map("cancelled"), detail())), "cancelled");
});

test("sent back by the record or by the service: the work is not shown as done", () => {
  const facts = { ...detail(), observations: [{ deliveryId: "d1", observer: "我", result: "failed", createdAt: at(1) }] } as unknown as Facts;
  for (const place of ["waiting_other", "doing", "rework"] as const) assert.match(seen(facts, map(place))[2]!, /^做:now:/, place);
});

test("a goal map read before something happened here, or without this Task, says nothing of it", () => {
  assert.equal(standingOf(map("rework", null, at(0)), detail()), null);
  assert.equal(standingOf({ ...map("rework"), tasks: [] }, detail()), null);
  assert.equal(standingOf(null, detail()), null);
  // Started, reworded or closed since: each writes something the map has not seen.
  const reworded = detail();
  reworded.revision = { ...reworded.revision, createdAt: at(3) };
  assert.equal(standingOf(map("rework"), reworded), null);
  assert.equal(standingOf(map("handed_over"), { ...detail(), closures: [{ createdAt: at(3) }] } as unknown as Facts), null);
});
