// Who can sign for a delivery, and so whom it waits for: one rule, asked where the word is recorded and where 等你 is said.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canSignAcceptance, judgeMyDelivery } from "../src/delivery-for-me.ts";
import type { LeaderWorkTask } from "../src/work-index.ts";

const person = { actorId: "person", human: true }, otherPerson = { actorId: "other", human: true }, agent = { actorId: "check", human: false };

test("an agent signs what an agent is to accept, the person named signs what a person is to accept", () => {
  assert.deepEqual([person, otherPerson, agent].map(reader => canSignAcceptance("independent_agent", "check", reader)), [false, false, true]);
  assert.deepEqual([person, otherPerson, agent].map(reader => canSignAcceptance("human_required", "person", reader)), [true, false, false]);
  assert.equal(canSignAcceptance("human_required", "check", agent), false, "an agent does not become a person by being named");
  // Nothing declared: as before the rule.
  for (const mode of [null, undefined]) assert.deepEqual([person, otherPerson, agent].map(reader => canSignAcceptance(mode, "person", reader)), [true, true, true]);
});

const task = (consumer: string, acceptanceMode: string | null | undefined, change: Record<string, unknown> = {}) => ({
  taskState: "in_progress", currentRevisionId: "r",
  delivery: { deliveryId: "d", taskRevisionId: "r", technicalResult: "passed", consumer, useRequired: true, observationResult: null, observationActorId: null, observationKind: null,
    ...(acceptanceMode === undefined ? {} : { acceptanceMode }) }, ...change } as unknown as LeaderWorkTask);

test("a delivery that names a person and only an agent may accept does not wait for the person", () => {
  assert.deepEqual(judgeMyDelivery(task("person", "independent_agent"), "person", true), { kind: "none", reason: "cannot-sign" });
  assert.deepEqual(judgeMyDelivery(task("check", "independent_agent"), "check", false), { kind: "waiting", last: null });
  assert.deepEqual(judgeMyDelivery(task("person", "human_required"), "person", true), { kind: "waiting", last: null });
  assert.deepEqual(judgeMyDelivery(task("person", "human_required"), "person", false), { kind: "none", reason: "cannot-sign" });
});

test("without the mode, or without knowing who reads, nothing is concluded from it", () => {
  assert.deepEqual(judgeMyDelivery(task("person", null), "person", true), { kind: "waiting", last: null });
  assert.deepEqual(judgeMyDelivery(task("person", undefined), "person", true), { kind: "waiting", last: null }, "an older service leaves the mode out");
  assert.deepEqual(judgeMyDelivery(task("person", "independent_agent"), "person"), { kind: "waiting", last: null });
});

test("a person who is a member of a Flow's check does not sign for it either", () => {
  const steps = { flowSteps: [{ actorId: "person", state: "waiting" }, { actorId: "check", state: "waiting" }] };
  assert.deepEqual(judgeMyDelivery(task("check", "independent_agent", steps), "person", true), { kind: "none", reason: "cannot-sign" });
  assert.deepEqual(judgeMyDelivery(task("check", "independent_agent", steps), "check", false), { kind: "waiting", last: null });
});
