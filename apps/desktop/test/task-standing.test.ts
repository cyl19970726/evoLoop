/** The Task's page says where a Task stands as 目标与任务 does: the service's place decides. */
import assert from "node:assert/strict";
import test from "node:test";
import { phaseOf, standingOf, stepsOf, type Facts } from "../src/renderer/pages/task/model";
import type { GoalMap, GoalMapTask, TaskPlace } from "../src/shared/goal-map";
import { withStands, type OfRow } from "../src/shared/steps";
import { colourOf, placeOf } from "../src/renderer/pages/goals/look";
import { taskFacts } from "../src/renderer/pages/task";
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

test("what came to nothing, and what was sent back: the card, the Task's page and 目标与任务 say the same words of it, in the same colour", () => {
  const minute = 60_000, now = Date.parse(at(2)), failed = { ...detail(), deliveries: [{ ...detail().deliveries![0]!, technicalResult: "failed" }] } as unknown as Facts;
  const none = { ...detail(), deliveries: [] } as unknown as Facts, tried = { ...detail(), observations: [{ id: "o1", deliveryId: "d1", observer: "我", result: "notUsed", createdAt: at(1) }] } as unknown as Facts;
  const used = { ...detail(), observations: [{ id: "o1", deliveryId: "d1", observer: "我", result: "used", createdAt: at(1) }], completion: { boundary: "used", liveUse: { records: [{ deliveryId: "d1", result: "bad", createdAt: at(1), usedAt: at(1) }] } } } as unknown as Facts;
  const redone = { ...tried, revision: { ...tried.revision, id: "r2", createdAt: at(1) } } as Facts;
  const says = (facts: Facts, place: TaskPlace, again?: GoalMapTask["again"], { stop = false, row = null as OfRow | null, waited = 5, lead = null as string | null } = {}) => {
    const drawn = map(place), list = withStands({ ...drawn, tasks: drawn.tasks.map(task => ({ ...task, since: new Date(now - waited * minute).toISOString(), ...again && { again } })) }, stop ? [{ taskId: "t1", cause: "连不上模型" }] : [], lead);
    const standing = standingOf(list, facts)!, card = taskFacts(facts, standing);
    const step = stepsOf(facts, "我", id => id, null, standing, null, "Asia/Shanghai", row).find(step => step.state === "now")!;
    return [card.status.words, placeOf(list.tasks[0]!), step.note, card.status.place, colourOf(list.tasks[0]!), step.tone];
  };
  // Nobody is at it: grey, and never red for how long, which only 协作 can tell. Red where somebody stands still in it, as the list of the team has them.
  const grey = ["not_started", "not_started", "still"], red = ["rework", "rework", "still"];
  const same = (words: string, whose = "开发甲，") => [words, words, whose + words, ...words.startsWith("停住了") ? red : grey];
  const stopped = "停住了：连不上模型", nobody = { unasked: true, back: false };
  assert.deepEqual(says(none, "doing", "broke", { stop: true }), same(stopped), "stopped, and that one still stands");
  for (const waited of [5, 31, 3000]) assert.deepEqual(says(none, "doing", "broke", { waited }), same("没做成，等重做"));
  assert.deepEqual(says(failed, "doing", "check"), same("检查没过，等重交"));
  assert.deepEqual(says(none, "doing", "redo"), same("等重做"), "nothing says why");
  for (const row of [nobody, null]) assert.deepEqual(says(none, "doing", "nobody", { row }), same("还没派人", ""), "to be given to somebody: no name before it");
  // A person's own Session had it: it is for the lead now, whoever the Task belongs to.
  for (const row of [{ unasked: false, back: false }, null]) assert.deepEqual([says(none, "doing", "merged", { row }), says(failed, "doing", "stuck", { row })], [same("PR 已经合了，等统筹收", ""), same("会话做不下去，等统筹定", "")]);
  assert.deepEqual(says(none, "doing", "stuck", { stop: true }), same(stopped), "it still stands, and why is said");
  // By their name, where the team tells who that is: in the words, and in whose turn it is.
  assert.deepEqual([says(none, "doing", "merged", { lead: "小周" }), says(none, "doing", "stuck", { lead: "小周" })], [same("PR 已经合了，等小周收", ""), same("会话做不下去，等小周定", "")]);
  const left = { ...map("doing"), tasks: map("doing").tasks.map(task => ({ ...task, again: "merged" as const, waitingOn: "统筹" })) };
  assert.deepEqual([withStands(left, [], "小周"), withStands(left, [], null), withStands(map("doing"), [], "小周")].map(list => list.tasks[0]!.waitingOn), ["小周", "统筹", map("doing").tasks[0]!.waitingOn]);
  assert.deepEqual(says(none, "doing", "nobody", { stop: true, row: { unasked: false, back: false } }), same(stopped), "given to nobody, and one of the person's own stands still in it");
  for (const [what, facts] of Object.entries({ "by who tried it": tried, "by a real use": used, "and made again, which broke off": redone }))
    assert.deepEqual(says(facts, "rework"), ["返工", "返工", "开发甲返工", "rework", "rework", "still"], what);
  assert.deepEqual(says(redone, "doing", undefined, { row: { unasked: false, back: true } }), ["在做", "在做", "开发甲返工", "doing", "doing", "working"], "being made again now");
  // One step of its Flow sent it back, who is asked last found it good, and somebody is at it before a new Run: neither made nor accepted.
  const undone = { ...detail(), proposal: { ...detail().proposal, consumer: "我", flowName: "改代码", useRequired: true }, observations: [{ id: "o1", deliveryId: "d1", observer: "架构", result: "failed", createdAt: at(1) }, { id: "o2", deliveryId: "d1", observer: "我", result: "used", createdAt: at(2) }] } as unknown as Facts;
  assert.deepEqual(says(undone, "doing", undefined, { row: { unasked: false, back: true } }), ["在做", "在做", "开发甲返工", "doing", "doing", "working"]);
  assert.equal(taskFacts(undone, standingOf(map("doing"), undone)).steps.find(step => step.name === "验收")?.state, "now", "the card does not have it accepted either");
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
