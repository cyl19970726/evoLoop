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

const facts = (task: string, more: object = {}, place: string | null = null, closed = false, forYou = false) =>
  taskFacts({ task: { state: task }, revision: { id: "r1" }, ...more } as never, place ? { place, closed, forYou } as never : null);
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

test("waiting for the acceptance is not yet real use, and only a Task that asks for real use has that step", () => {
  const shown = (boundary: string, place: string | null, more: object = {}, task = "in_progress") =>
    facts(task, { ...handedIn, proposal: { useRequired: true }, completion: { boundary }, ...more }, place as never).steps.map(step => `${step.name}:${step.state}`).slice(3);
  assert.deepEqual(shown("used", "waiting_you"), ["验收:now", "真用过:ahead", "完成:ahead"]);
  assert.deepEqual(shown("delivered", "waiting_you"), ["验收:now", "完成:ahead"]);
  assert.deepEqual(shown("used", "handed_over"), ["验收:done", "真用过:now", "完成:ahead"]);
  assert.deepEqual(shown("delivered", "handed_over", {}, "done"), ["验收:done", "完成:done"]);
  // Used for real though nobody asked for it: then there is such a step to show.
  assert.deepEqual(shown("delivered", "used", {}, "done"), ["验收:done", "真用过:done", "完成:done"]);
  // Sent back by the acceptance it is the acceptance that did not pass; sent back by a real use, it is the use.
  assert.deepEqual(shown("used", "rework"), ["验收:bad", "真用过:ahead", "完成:ahead"]);
  const unserved = { completion: { boundary: "used", liveUse: { records: [{ deliveryId: "d1", result: "bad", createdAt: at(3), usedAt: at(3) }] } } };
  assert.deepEqual(shown("used", "rework", unserved), ["验收:done", "真用过:bad", "完成:ahead"]);
  // The goal map not read: neither is lit.
  assert.deepEqual(shown("used", null), ["验收:ahead", "真用过:ahead", "完成:ahead"]);
});

test("a Task that asks only for delivery is past its acceptance once this delivery is accepted, by the rule its page goes by", () => {
  const delivery = { id: "d1", taskRevisionId: "r1", createdAt: at(1), technicalResult: "passed" };
  const seen = (result: string, more: object = {}) => ({ deliveryId: "d1", observer: "owner", result, createdAt: at(3), ...more });
  const steps = (more: object, place: string | null = "waiting_other") => facts("in_progress", { proposal: { useRequired: true, consumer: "owner" }, completion: { boundary: "delivered" },
    deliveries: [delivery], observations: [], ...more }, place).steps.map(step => `${step.name}:${step.state}`).slice(3);
  const open = ["验收:now", "完成:ahead"], passed = ["验收:done", "完成:now"];
  assert.deepEqual(steps({}), open);
  assert.deepEqual(steps({ observations: [seen("used")] }), passed);
  // Before the goal map has been read after it, too.
  assert.deepEqual(steps({ observations: [seen("used")] }, null), passed);
  // Somebody else's word, a word on another delivery, or one on the Task as it was worded before is not this delivery's acceptance.
  assert.deepEqual(steps({ observations: [seen("used", { observer: "someone" })] }), open);
  assert.deepEqual(steps({ observations: [seen("used", { deliveryId: "d0" })] }), open);
  assert.deepEqual(steps({ observations: [seen("used")], revision: { id: "r2" } }), open);
  // Sent back since, it is not passed.
  assert.deepEqual(steps({ observations: [seen("used"), seen("failed", { observer: "someone", createdAt: at(4) })] }, "rework"), ["验收:bad", "完成:ahead"]);
});

test("when it is the person's turn to use it, the card of a Task says so as every other place does", () => {
  assert.equal(facts("in_progress", handedIn, "handed_over", false, true).status.words, "等你去用");
  assert.equal(facts("in_progress", handedIn, "handed_over").status.words, "交了，还没真用");
});

test("a task says only what is stored about it", () => {
  assert.deepEqual(facts("todo").steps.map(step => step.state), ["ahead", "ahead", "ahead", "ahead"]);
  assert.equal(facts("todo").check, null);
  const delivered = facts("in_progress", handedIn, "waiting_you");
  assert.deepEqual([delivered.check, delivered.steps.map(step => step.state)], ["通过", ["done", "done", "done", "now"]]);
  // Somebody is to use it: a step of its own, done only once it really was.
  const again = { proposal: { useRequired: true }, deliveries: [{ id: "d1", createdAt: at(1), technicalResult: "passed" }, { id: "d2", createdAt: at(2), technicalResult: "failed" }] };
  assert.deepEqual(facts("in_progress", again, "doing").steps.map(step => `${step.name}:${step.state}`), ["开工:done", "交付:done", "检查:bad", "验收:ahead", "完成:ahead"]);
  assert.equal(facts("in_progress", again, "used").steps[4]!.state, "done");
  // Sent back by the acceptance is not a real use that went wrong; a record that it did not serve is.
  assert.deepEqual(facts("in_progress", again, "rework").steps.map(step => step.name), ["开工", "交付", "检查", "验收", "完成"]);
  const bad = { ...again, completion: { boundary: "used", liveUse: { records: [{ deliveryId: "d2", result: "bad", createdAt: at(3), usedAt: at(3) }] } } };
  assert.deepEqual([facts("in_progress", bad, "rework").steps[4]!.state, facts("in_progress", bad, "rework").steps[4]!.at], ["bad", at(3)]);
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
