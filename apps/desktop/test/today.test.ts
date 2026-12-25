import assert from "node:assert/strict";
import test from "node:test";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import { taskFacts } from "../src/renderer/pages/task";
import { progressOf, since, waitingId, waitingInOrder } from "../src/renderer/pages/today/order";
import { waitingCount } from "../src/shared/team";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

test("what holds an agent comes first, then what runs out soonest, then what has waited longest", () => {
  const request = (id: string, minute: number, expiresAt: string | null = null) => ({ kind: "decision_request", id, title: id, detail: "", at: at(minute), options: [], expiresAt });
  const decisions = { observedAt: at(0), items: [{ kind: "stage_proposal", id: "stage", title: "s", at: at(0) }, request("old", 1), request("soon", 9, at(60)), request("new", 5)],
    sessionQuestions: [{ id: "turn", at: at(30), questions: [{ id: "q", question: "哪里" }] }] } as unknown as DecisionsForMe;
  assert.deepEqual(waitingInOrder(decisions).map(waitingId), ["turn", "soon", "old", "new", "stage"]);
});

test("the number beside 今天 and what 今天 draws are the same things", () => {
  const decisions = { items: [{ kind: "stage_proposal", id: "stage", title: "s", at: at(0) }],
    sessionQuestions: [{ id: "asks", at: at(1), questions: [{ id: "q", question: "哪里" }] }, { id: "empty", at: at(2), questions: [] }] } as unknown as DecisionsForMe;
  assert.equal(waitingCount(decisions), waitingInOrder(decisions).length);
  assert.equal(waitingCount(decisions), 2);
});

test("how long something has waited, in the largest unit that fits", () => {
  const from = at(0), after = (minutes: number) => since(from, Date.parse(from) + minutes * 60_000);
  assert.deepEqual([after(0), after(4), after(16 * 60), after(9 * 24 * 60)], ["不到 1 分钟", "4 分钟", "16 小时", "9 天"]);
});

const facts = (task: string, more: object = {}, place: string | null = null, closed = false) =>
  taskFacts({ task: { state: task }, ...more } as never, place ? { place, closed } as never : null);
const handedIn = { deliveries: [{ id: "d1", createdAt: at(1), technicalResult: "passed" }] };

test("the words of where a Task stands are the goal map's, never guessed from its own record", () => {
  assert.equal(facts("in_progress", handedIn).status.words, "还没读到");
  assert.equal(facts("done", handedIn).status.words, "还没读到");
  assert.deepEqual(facts("in_progress", handedIn, "waiting_you").status, { words: "等你", place: "waiting_you" });
  assert.equal(facts("in_progress", handedIn, "rework").status.words, "返工");
  assert.equal(facts("in_progress", handedIn, "handed_over").status.words, "交了，还没真用");
  assert.equal(facts("done", handedIn, "handed_over", true).status.words, "关了，没有真用记录");
});

test("a passed acceptance is not real use", () => {
  const passed = { ...handedIn, observations: [{ deliveryId: "d1", result: "used", createdAt: at(3) }] };
  const accepted = facts("in_progress", passed, "handed_over");
  assert.deepEqual([accepted.used, accepted.steps.map(step => step.name)], [false, ["开工", "交付", "检查", "完成"]]);
  assert.equal(facts("done", passed, "handed_over", true).used, false);
  assert.equal(facts("done", passed, "used", true).used, true);
});

test("a task says only what is stored about it", () => {
  assert.deepEqual(facts("todo").steps.map(step => step.state), ["ahead", "ahead", "ahead", "ahead"]);
  assert.equal(facts("todo").check, null);
  const delivered = facts("in_progress", handedIn, "waiting_you");
  assert.deepEqual([delivered.check, delivered.steps.map(step => step.state)], ["通过", ["done", "done", "done", "now"]]);
  // Somebody is to use it: a step of its own, done only once it really was.
  const again = { proposal: { useRequired: true }, deliveries: [{ id: "d1", createdAt: at(1), technicalResult: "passed" }, { id: "d2", createdAt: at(2), technicalResult: "failed" }] };
  assert.deepEqual(facts("in_progress", again, "doing").steps.map(step => `${step.name}:${step.state}`), ["开工:done", "交付:done", "检查:bad", "真用过:ahead", "完成:ahead"]);
  assert.equal(facts("in_progress", again, "used").steps[3]!.state, "done");
  // Sent back by the acceptance is not a real use that went wrong; a record that it did not serve is.
  assert.equal(facts("in_progress", again, "rework").steps[3]!.state, "ahead");
  const bad = { ...again, completion: { boundary: "used", liveUse: { records: [{ deliveryId: "d2", result: "bad", createdAt: at(3), usedAt: at(3) }] } } };
  assert.deepEqual([facts("in_progress", bad, "rework").steps[3]!.state, facts("in_progress", bad, "rework").steps[3]!.at], ["bad", at(3)]);
  assert.deepEqual(facts("cancelled", {}, "cancelled").steps, []);
});

test("a goal counts the Tasks used for real; a service that does not say gives the done ones; cancelled ones are in neither", () => {
  const stage = (closed: number, total: number, more: { cancelled?: number; usedForReal?: number } = {}) => ({ tasks: { closed, total, ...more } });
  assert.deepEqual(progressOf([stage(3, 10, { cancelled: 2 }), stage(1, 4)]), { word: "办完", count: 2, total: 12 });
  // More used than done: one that is not closed yet was used.
  assert.deepEqual(progressOf([stage(3, 10, { cancelled: 2, usedForReal: 2 }), stage(0, 4, { cancelled: 0, usedForReal: 1 })]), { word: "真用过", count: 3, total: 12 });
  assert.deepEqual(progressOf([stage(5, 5, { cancelled: 0, usedForReal: 0 })]), { word: "真用过", count: 0, total: 5 }, "none used is a number, not a missing one");
  assert.equal(progressOf(undefined), null);
});
