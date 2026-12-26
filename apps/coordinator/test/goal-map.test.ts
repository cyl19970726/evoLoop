// The goal map's "等你" must not claim a delivery whose use is not due: one case per reason `judgeMyDelivery` gives for it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GoalMapTaskFacts } from "@evoloop/adapter-postgres/goal-map";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { goalMapTask } from "../src/goal-map/build.ts";

const consumer = "person", other = "lead", revision = "r2";
const lookup = { name: (id: string) => `名字 ${id}`, role: (id: string) => `职责 ${id}`, session: () => null, title: (id: string) => `任务 ${id}`,
  person: (id: string) => id === consumer || id === other };
const reader = (actorId: string) => ({ actorId, canReview: false, canAccept: true, human: true });

function facts(change: Partial<LeaderWorkTask> = {}, rest: Partial<GoalMapTaskFacts> = {}): GoalMapTaskFacts {
  const task = {
    taskId: "t", title: "改页面", taskState: "in_progress", currentRevisionId: revision, phase: "awaiting_acceptance", owner: "role",
    responsible: { kind: "consumer", id: consumer, label: `验收者 ${consumer}` }, assignment: null, dependencies: [], goal: null, stage: null,
    delivery: { deliveryId: "d", taskRevisionId: revision, technicalResult: "passed", consumer, useRequired: true, observationResult: null, observationActorId: null, observationKind: null },
    timing: { current: { startedAt: "2026-12-01T00:00:00.000Z" } }, dates: { completedAt: null }, ...change,
  } as unknown as LeaderWorkTask;
  return { task, usedForReal: false, usedAt: null, handedAt: null, useBy: null, useDueAt: null, artifactRef: null, myResult: null, ask: null, ...rest };
}
const read = (item: GoalMapTaskFacts, actorId: string) => goalMapTask(item, reader(actorId), lookup, "2026-12-02T00:00:00.000Z");

/** Read by the declared consumer and by somebody else: neither is waited for, and both are told the same. */
function notDue(item: GoalMapTaskFacts, waitingOn: string | null, waitingTaskId: string | null = null) {
  for (const who of [consumer, other]) {
    const seen = read(item, who);
    assert.deepEqual([seen.place, seen.forYou, seen.waitingOn, seen.waitingTaskId], ["waiting_other", false, waitingOn, waitingTaskId], who);
  }
}

test("a delivery that is due waits for its consumer, and for nobody else", () => {
  assert.deepEqual([read(facts(), consumer).place, read(facts(), other).place], ["waiting_you", "waiting_other"]);
});

for (const kind of ["waiting-precondition", "waiting-delivery", "missing-question", "purpose-unspecified"] as const)
  test(`not waited for while the reading is ${kind}: the Task's owner is`, () => {
    notDue(facts({ reader: { kind, consumer } as never }), "职责 role");
  });

test("a declared precondition nobody marked holds back an agent's acceptance too", () => {
  notDue(facts({ acceptanceConvention: { readiness: "waiting_precondition", acceptanceTarget: null } as never }), "职责 role");
  notDue(facts({ owner: null, acceptanceConvention: { readiness: "waiting_precondition", acceptanceTarget: null } as never }), null);
});

test("handled: the reader followed it up with another Task, which is what is waited for", () => {
  notDue(facts({ reader: { kind: "followed", nextTask: { id: "next" } } as never,
    responsible: { kind: "task", id: "next", label: "下一件" } }), "任务 next", "next");
});

test("not passed: a delivery whose technical check failed is not for anyone to try", () => {
  const item = facts();
  item.task.delivery!.technicalResult = "failed";
  notDue(item, "职责 role");
});

test("old revision: a delivery of earlier words is not for anyone to try", () => {
  const item = facts();
  item.task.delivery!.taskRevisionId = "r1";
  notDue(item, "职责 role");
});

test("my own word on this delivery settles it, whoever spoke last", () => {
  const item = facts({}, { myResult: "used" });
  item.task.delivery!.observationActorId = "someone";
  item.task.delivery!.observationResult = "notUsed";
  assert.deepEqual([read(item, consumer).place, read(item, consumer).forYou], ["waiting_other", false]);
});

test("an acceptance declared for a person is not an agent's to answer", () => {
  const item = facts({ acceptanceConvention: { readiness: "ready", acceptanceTarget: "human" } as never });
  assert.equal(goalMapTask(item, { ...reader(consumer), human: false }, lookup, "2026-12-02T00:00:00.000Z").place, "waiting_other");
  assert.equal(read(item, consumer).place, "waiting_you");
});

test("a question put to me is still mine while the acceptance is not due", () => {
  const item = facts({ acceptanceConvention: { readiness: "waiting_precondition", acceptanceTarget: null } as never },
    { ask: { from: consumer, at: "2026-12-01T12:00:00.000Z", mine: true } });
  assert.deepEqual([read(item, consumer).place, read(item, consumer).waitingOn], ["waiting_you", `名字 ${consumer}`]);
});

test("what a Task waits for is named, met or not, and none is an empty list", () => {
  const item = facts({ dependencies: [{ taskId: "a", acceptanceSatisfied: true }, { taskId: "b", acceptanceSatisfied: false }] as never });
  assert.deepEqual(read(item, consumer).dependsOn, ["a", "b"]);
  assert.deepEqual(read(facts(), consumer).dependsOn, []);
});

/** The delivery as the task list gives it, with who accepts it. */
const accepted = (acceptanceMode: string | null, change: Partial<LeaderWorkTask> = {}, rest: Partial<GoalMapTaskFacts> = {}) => {
  const item = facts(change, rest);
  (item.task.delivery as { acceptanceMode?: string | null }).acceptanceMode = acceptanceMode;
  return item;
};

test("an old Task that names a person where only an agent may sign waits for its owner, whoever reads it", () => {
  notDue(accepted("independent_agent"), "职责 role");
  assert.equal(read(accepted("independent_agent"), consumer).forYouTo, null);
  // A person this machine's identity file does not hold (a Hub account) is known for one as they read it themselves.
  const hub = { ...lookup, person: () => false }, itself = goalMapTask(accepted("independent_agent"), reader(consumer), hub, "2026-12-02T00:00:00.000Z");
  assert.deepEqual([itself.place, itself.waitingOn, itself.forYou], ["waiting_other", "职责 role", false]);
  // The same words naming an agent wait for that agent.
  const named = accepted("independent_agent", { responsible: { kind: "consumer", id: "check", label: "验收者 check" } as never });
  named.task.delivery!.consumer = "check";
  assert.deepEqual([read(named, consumer).place, read(named, consumer).waitingOn], ["waiting_other", "名字 check"]);
  assert.equal(goalMapTask(named, { ...reader("check"), human: false }, lookup, "2026-12-02T00:00:00.000Z").place, "waiting_you");
  // A Flow waits for a member who is a person: that person cannot sign either.
  named.task.flowSteps = [{ actorId: consumer, state: "waiting" }] as never;
  named.task.responsible = { kind: "consumer", id: consumer, label: "验收者" };
  assert.equal(read(named, consumer).place, "waiting_other");
});

test("what waits for me says whether I am to accept it or to use it", () => {
  assert.deepEqual([read(accepted("human_required"), consumer).forYouTo, read(accepted("human_required"), other).forYouTo], ["accept", null]);
  assert.equal(read(accepted(null), consumer).forYouTo, "accept", "an old Task that says nothing of who accepts");
  const handed = accepted("human_required", { phase: "awaiting_live_use" } as never, { useBy: consumer, useDueAt: "2026-12-01T00:00:00.000Z" });
  assert.deepEqual([read(handed, consumer).place, read(handed, consumer).forYou, read(handed, consumer).forYouTo], ["handed_over", true, "use"]);
  assert.equal(read(handed, other).forYouTo, null);
  const later = accepted("human_required", { phase: "awaiting_live_use" } as never, { useBy: consumer, useDueAt: "2026-12-09T00:00:00.000Z" });
  assert.deepEqual([read(later, consumer).forYou, read(later, consumer).forYouTo], [false, null], "not before the day agreed");
});

test("a question, an opinion or a closing that waits for me is neither", () => {
  const ask = { from: consumer, at: "2026-12-01T12:00:00.000Z", mine: true };
  for (const item of [accepted("human_required", { phase: "doing" } as never, { ask }), accepted("human_required", {}, { ask }),
    accepted("human_required", { reader: { kind: "opinion", consumer } as never }),
    accepted("human_required", { phase: "awaiting_close", responsible: { kind: "user", id: consumer, label: "关闭的人" } } as never)])
    assert.deepEqual([read(item, consumer).forYou, read(item, consumer).forYouTo], [true, null], item.task.phase);
});

test("a Task that waits to be closed, with nobody named for it, waits for the lead by the name the pages use", () => {
  const closing = (id: string | null) => read(accepted("human_required", { phase: "awaiting_close", responsible: { kind: "leader", id, label: "负责关闭的 Leader" } } as never), consumer);
  assert.deepEqual([closing(null).place, closing(null).waitingOn], ["waiting_other", "统筹"]);
  // One who is named goes by their own name.
  assert.equal(closing(other).waitingOn, `名字 ${other}`);
});
