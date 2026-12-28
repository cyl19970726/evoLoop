// The goal map's "等你" must not claim a delivery whose use is not due: one case per reason `judgeMyDelivery` gives for it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GoalMapFacts, GoalMapTaskFacts } from "@evoloop/adapter-postgres/goal-map";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { buildGoalMap, goalMapTask } from "../src/goal-map/build.ts";

const consumer = "person", other = "lead", revision = "r2";
const lookup = { name: (id: string) => `名字 ${id}`, role: (id: string) => id === "role" ? "职责 role" : null, session: () => null, title: (id: string) => `任务 ${id}`,
  person: (id: string) => id === consumer || id === other };
const reader = (actorId: string) => ({ actorId, canReview: false, canAccept: true, human: true });

function facts(change: Partial<LeaderWorkTask> = {}, rest: Partial<GoalMapTaskFacts> = {}): GoalMapTaskFacts {
  const task = {
    taskId: "t", title: "改页面", taskState: "in_progress", currentRevisionId: revision, phase: "awaiting_acceptance", owner: "role",
    responsible: { kind: "consumer", id: consumer, label: `验收者 ${consumer}` }, assignment: null, dependencies: [], goal: null, stage: null,
    delivery: { deliveryId: "d", taskRevisionId: revision, technicalResult: "passed", consumer, useRequired: true, observationResult: null, observationActorId: null, observationKind: null },
    timing: { current: { startedAt: "2026-12-01T00:00:00.000Z" } }, dates: { completedAt: null }, ...change,
  } as unknown as LeaderWorkTask;
  return { task, usedForReal: false, usedAt: null, handedAt: null, useBy: null, useDueAt: null, artifactRef: null, myResult: null, ask: null, hasTurn: false, ownSessionHasIt: false, ranBy: null, checkedAt: null, ...rest };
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

test("who is waited for is told by ID too, but only where it is somebody: a name may be anybody's", () => {
  const who = (item: GoalMapTaskFacts, as = other) => read(item, as).waitingActorId;
  assert.equal(who(accepted("human_required")), consumer);
  assert.equal(who(accepted("human_required"), consumer), consumer, "also when it is the one who reads");
  assert.equal(who(accepted("human_required", { phase: "doing" } as never, { ask: { from: "asked", at: "2026-12-01T12:00:00.000Z", mine: false } })), "asked");
  assert.equal(who(accepted("human_required", { phase: "awaiting_live_use" } as never, { useBy: consumer })), consumer);
  const closing = (id: string | null) => who(accepted("human_required", { phase: "awaiting_close", responsible: { kind: "leader", id, label: "x" } } as never));
  assert.deepEqual([closing(other), closing(null)], [other, null], "the lead by no name is nobody in particular");
  // Who follows a Task up may write anything there: a Role is none, whatever it was written down as.
  assert.equal(closing("role"), null);
  // A Role, a Session and another Task are no identity, whatever their name is.
  assert.equal(who(accepted("independent_agent")), null);
  assert.equal(who(accepted("human_required", { phase: "ready", responsible: { kind: "role", id: "role", label: "x" } } as never)), null);
  assert.equal(who(accepted("human_required", { phase: "ready", responsible: { kind: "session", id: "s", label: "x" } } as never)), null);
  const behind = read(accepted("human_required", { phase: "blocked", responsible: { kind: "task", id: "first", label: "x" }, waitingTask: { taskId: "first" } } as never), other);
  assert.deepEqual([behind.waitingTaskId, behind.waitingActorId], ["first", null]);
  assert.equal(who(accepted("human_required", { taskState: "cancelled" } as never)), null);
});

test("a Task that waits to be closed, with nobody named for it, waits for the lead by the name the pages use", () => {
  const closing = (id: string | null) => read(accepted("human_required", { phase: "awaiting_close", responsible: { kind: "leader", id, label: "负责关闭的 Leader" } } as never), consumer);
  assert.deepEqual([closing(null).place, closing(null).waitingOn], ["waiting_other", "统筹"]);
  // One who is named goes by their own name.
  assert.equal(closing(other).waitingOn, `名字 ${other}`);
});

const assigned = (state: string, change: object = {}) => ({ state, targetKind: "owned", targetId: "s1", recipientActorId: "worker", ...change }) as never;
const doing = (phase: string, change: Partial<LeaderWorkTask> = {}, rest: Partial<GoalMapTaskFacts> = {}) =>
  read(facts({ phase: phase as never, delivery: null, responsible: { kind: "role", id: "role", label: "" }, ...change }, rest), other);

test("whether anybody is at work on it: a Run, a Turn of the Session it is given to, or an own Session that has it", () => {
  assert.deepEqual([doing("running").place, doing("running").working], ["doing", true]);
  assert.equal(doing("ready", { assignment: assigned("accepted") }, { hasTurn: true }).working, true);
  assert.equal(doing("ready", {}, { ownSessionHasIt: true }).working, true);
  assert.equal(doing("rework", {}, { ownSessionHasIt: true }).working, true);
  assert.equal(doing("unknown").working, true, "a Run nothing was heard from may still be going, as on the work board");
});

test("started, and nobody is at work on it: the place stays, and the Task says so", () => {
  for (const [what, seen] of Object.entries({
    "stopped, or never run": doing("ready", { assignment: assigned("accepted") }), "not taken yet": doing("awaiting_assignment", { assignment: assigned("assigned") }),
    "given to nobody": doing("unassigned"), "its Run is over and nothing was handed in": doing("awaiting_delivery", { assignment: assigned("accepted") }),
    "waits in a line": doing("ready", { sessionLine: { sessionId: "s1", state: "queued" } }),
    "its turn in the line has come, and nothing runs yet": doing("ready", { sessionLine: { sessionId: "s1", state: "starting" } }) })) assert.deepEqual([seen.place, seen.working], ["doing", false], what);
  assert.equal(doing("closed", { taskState: "done" }, { hasTurn: true, ownSessionHasIt: true }).working, false);
});

const run = (state: string, stopped = false) => ({ latestRun: { runId: "x", state, sessionId: "s1", stopped: stopped ? { by: "lead", at: "2026-12-01T00:00:00.000Z", reason: null } : null } }) as never as Partial<LeaderWorkTask>;
const failedCheck = { delivery: { deliveryId: "d", taskRevisionId: revision, technicalResult: "failed" } } as never as Partial<LeaderWorkTask>;
test("rework is what somebody sent back, until it is handed over anew or made again; what nobody sent back is under way, and says why nobody is at it", () => {
  const theirs = { assignment: assigned("accepted"), sentBack: false }, back = { ...theirs, sentBack: true }, stopped = run("interrupted", true);
  // A Run writes the Task anew: who took it before that has it of the revision before, and who had not is asked to take it once more.
  const before = { ...theirs, assignment: assigned("accepted", { taskRevisionId: "older" }) }, asked = { ...theirs, assignment: assigned("assigned") };
  const seen = (phase: string, change: Partial<LeaderWorkTask>, rest: Partial<GoalMapTaskFacts> = {}) => { const { place, again, working } = doing(phase, change, rest); return [place, again, working]; };
  for (const [what, got, want] of [
    ["stopped", seen("ready", { ...theirs, ...stopped }), ["doing", "broke", false]],
    ["stopped, taken before it began", seen("unassigned", { ...before, ...stopped }), ["doing", "broke", false]],
    ["stopped, begun out of a line and not taken", seen("awaiting_assignment", { ...asked, ...stopped }), ["doing", "broke", false]],
    ["stopped, and given to another, who has not taken it", seen("awaiting_assignment", { sentBack: false, assignment: assigned("assigned", { targetId: "s2" }), ...stopped }), ["doing", undefined, false]],
    ["held in the line of who is to have it", seen("unassigned", { ...before, sessionLine: { sessionId: "s1", state: "suspended" } as never }), ["doing", "nobody", false]],
    ["reworded, and to be given out anew", seen("unassigned", before), ["doing", "nobody", false]],
    ["given to nobody", seen("ready", { assignment: null, sentBack: false }), ["doing", "nobody", false]],
    ["given to nobody, and an own Session has it", seen("ready", { assignment: null, sentBack: false }, { ownSessionHasIt: true }), ["doing", undefined, true]],
    ["given out, and not taken yet", seen("awaiting_assignment", asked), ["doing", undefined, false]],
    ["broke off", seen("rework", { ...theirs, ...run("failed") }), ["doing", "broke", false]],
    ["lost", seen("rework", { ...theirs, ...run("interrupted") }), ["doing", "broke", false]],
    ["its check failed", seen("rework", { ...theirs, ...run("completed"), ...failedCheck }), ["doing", "check", false]],
    ["sent back", seen("rework", { ...back, ...run("completed") }), ["rework", undefined, false]],
    ["sent back, and the next Run broke off", seen("rework", { ...back, ...run("failed") }), ["rework", undefined, false]],
    ["sent back, and the next Run was stopped", seen("ready", { ...back, ...stopped }), ["rework", undefined, false]],
    ["sent back, and stopped, taken before it began", seen("unassigned", { ...before, sentBack: true, ...stopped }), ["rework", undefined, false]],
    ["sent back, stopped, and given back", seen("unassigned", { assignment: null, sentBack: true, ...stopped }), ["rework", undefined, false]],
    ["sent back, and only reworded since", seen("unassigned", { ...before, sentBack: true }), ["rework", undefined, false]],
    ["sent back, and given out again", seen("awaiting_assignment", { ...asked, sentBack: true }), ["rework", undefined, false]],
    ["sent back, and in a line again", seen("ready", { ...back, sessionLine: { sessionId: "s1", state: "queued" } as never }), ["rework", undefined, false]],
    ["sent back, made again, and not handed over", seen("awaiting_delivery", { ...back, ...run("completed") }), ["rework", undefined, false]],
    ["sent back, and an own Session makes it again", seen("rework", back, { ownSessionHasIt: true }), ["doing", undefined, true]],
    ["sent back, and it waits for another Task", seen("blocked", back), ["waiting_other", undefined, false]],
    ["sent back, given out again, and I am asked something", seen("ready", back, { ask: { from: consumer, at: "2026-12-01T12:00:00.000Z", mine: true } }), ["waiting_you", undefined, false]],
    ["sent back, and made again now", seen("running", { ...back, ...run("running") }), ["doing", undefined, true]],
    ["stopped, and given back", seen("ready", { assignment: assigned("released"), sentBack: false, ...stopped }), ["doing", "nobody", false]],
    ["stopped, and in a line again", seen("unassigned", { ...before, ...stopped, sessionLine: { sessionId: "s1", state: "queued" } as never }), ["doing", undefined, false]],
    ["broke off, and an own Session has it", seen("rework", { ...theirs, ...run("failed") }, { ownSessionHasIt: true }), ["doing", undefined, true]],
    ["broke off, and I am asked something", seen("rework", { ...theirs, ...run("failed") }, { ask: { from: consumer, at: "2026-12-01T12:00:00.000Z", mine: true } }), ["waiting_you", undefined, false]],
    ["to be made again, and nothing says why", seen("rework", { ...theirs, ...run("completed") }), ["doing", "redo", false]],
    ["a database that cannot tell", seen("rework", { ...theirs, sentBack: null, ...run("failed") }), ["rework", undefined, false]],
  ] as const) assert.deepEqual(got, want, what);
});
test("an own Session had it and left it to the lead: that is what is said, since then, and not that it is to be given to somebody", () => {
  const at = "2026-12-01T09:00:00.000Z", left = (why: "merged" | "stuck") => ({ assignment: null, sentBack: false, ownSessionLeft: { why, at } });
  const seen = (phase: string, change: Partial<LeaderWorkTask>, rest: Partial<GoalMapTaskFacts> = {}) => { const { place, again, working, since } = doing(phase, change, rest); return [place, again, working, since === at]; };
  for (const why of ["merged", "stuck"] as const) for (const [what, got, want] of [
    ["not handed in", seen("ready", left(why)), ["doing", why, false, true]],
    ["its check had failed", seen("rework", { ...left(why), ...failedCheck }), ["doing", why, false, true]],
    ["given to somebody and given back", seen("ready", { ...left(why), assignment: assigned("released") }), ["doing", why, false, true]],
    ["given to somebody since", seen("ready", { ...left(why), assignment: assigned("accepted") }), ["doing", undefined, false, false]],
    ["in somebody's line since", seen("ready", { ...left(why), sessionLine: { sessionId: "s1", state: "queued" } as never }), ["doing", undefined, false, false]],
    ["sent back", seen("rework", { ...left(why), sentBack: true }), ["rework", undefined, false, false]],
    ["I am asked something", seen("ready", left(why), { ask: { from: consumer, at: "2026-12-01T12:00:00.000Z", mine: true } }), ["waiting_you", undefined, false, false]],
  ] as const) assert.deepEqual(got, want, `${why}: ${what}`);
  assert.deepEqual([doing("ready", { ...left("merged"), ownSessionLeft: { why: "merged", at: null } })].map(({ again, since }) => [again, since]), [["merged", null]], "not told since when");
  // The list names the role the Task belongs to; whoever is waited for is said in the same words as everywhere.
  const of = { ...left("merged"), owner: "role", responsible: { kind: "role", id: "role", label: "" } } as Partial<LeaderWorkTask>;
  assert.deepEqual([doing("ready", of).waitingOn, doing("ready", { ...of, ownSessionLeft: null }).waitingOn === "统筹"], ["统筹", false]);
  // Done by a person by hand and handed back, it is for whoever gave it to them to look at.
  const handedBack = doing("ready", { ...of, personalHandoff: { state: "submitted", recipientActorId: other, version: 3, taskRevisionId: revision, reviewBy: consumer } }); assert.deepEqual([handedBack.place, handedBack.again], ["waiting_other", undefined]);
});

test("somebody outside has taken it: whether they are at it is not known here, so nothing is said", () => {
  const outside = (state: string, rest: Partial<GoalMapTaskFacts> = {}) => doing("ready", { assignment: assigned(state, { targetKind: "external", targetId: "elsewhere" }) }, rest);
  assert.equal("working" in JSON.parse(JSON.stringify(outside("accepted"))), false);
  assert.deepEqual([outside("assigned").working, outside("released").working, outside("accepted", { ownSessionHasIt: true }).working], [false, false, true]);
  const over = doing("closed", { taskState: "done", assignment: assigned("accepted", { targetKind: "external", targetId: "elsewhere" }) }); assert.equal(over.working, false);
});

test("whose work it was: the Session that ran it, else the one it is given to; given back it is nobody's, whoever did it by hand afterwards", () => {
  const delivered = { deliveryId: "d", taskRevisionId: "r", technicalResult: "passed" } as never, done = { taskState: "done" as const, delivery: delivered };
  // Given to one, given back, run and handed in by another: the other's. By hand: whose cannot be told.
  assert.equal(doing("closed", { ...done, assignment: assigned("released") }, { ranBy: "s2" }).workSessionId, "s2");
  assert.equal(doing("closed", { ...done, assignment: assigned("released") }).workSessionId, null);
  // Done by the one it was given to: still theirs when the Task is over, though nobody has it now.
  const over = doing("closed", { ...done, assignment: assigned("accepted") }, { ranBy: "s1" });
  assert.deepEqual([over.sessionId, over.workSessionId], [null, "s1"]);
  assert.equal(doing("closed", { ...done, assignment: assigned("accepted") }).workSessionId, "s1", "handed in without a Run");
  // Run by somebody else than the one it is given to: who ran it counts.
  assert.equal(doing("awaiting_acceptance", { delivery: delivered, assignment: assigned("accepted") }, { ranBy: "s2" }).workSessionId, "s2");
});

test("nothing handed in yet: the work is of the one it is given to, and of nobody once that one gave it back", () => {
  assert.equal(doing("ready", { assignment: assigned("accepted") }).workSessionId, "s1");
  assert.equal(doing("cancelled", { taskState: "cancelled", assignment: assigned("accepted") }).workSessionId, "s1");
  assert.equal(doing("ready", { assignment: assigned("released") }).workSessionId, null);
  assert.equal(doing("ready").workSessionId, null);
  assert.equal(doing("ready", { assignment: assigned("accepted", { targetKind: "external", targetId: "elsewhere" }) }).workSessionId, null);
  // Waiting in a line is not being given it: who has it next is said by `sessionId`.
  const queued = doing("ready", { assignment: assigned("released"), sessionLine: { sessionId: "s2", state: "queued" } });
  assert.deepEqual([queued.sessionId, queued.workSessionId], ["s2", null]);
});

test("who looked at the current delivery last, whatever they said, and nobody when there is no delivery or nobody looked", () => {
  const looked = facts({}, { checkedAt: "2026-12-01T09:00:00.000Z" });
  looked.task.delivery!.observationActorId = "check"; looked.task.delivery!.observationResult = "notUsed";
  assert.deepEqual(read(looked, other).checkedBy, { id: "check", name: "名字 check", at: "2026-12-01T09:00:00.000Z" });
  assert.equal(read(facts(), other).checkedBy, null);
  assert.equal(doing("ready").checkedBy, null);
  // No name for them: said as none, the ID is not a name.
  const nameless = goalMapTask(looked, reader(other), { ...lookup, name: id => id }, "2026-12-02T00:00:00.000Z");
  assert.deepEqual(nameless.checkedBy, { id: "check", name: null, at: "2026-12-01T09:00:00.000Z" });
});

test("a stage whose Tasks are all over waits for a look back before its day, like in the web workbench; not one with none, or with some open", () => {
  const stage = (id: string, extra: object = {}) => ({ id, goalId: "g", deliverable: id, state: "active", version: 2, createdAt: "2026-11-01T00:00:00.000Z", ...extra });
  const stages = [stage("over"), stage("open"), stage("empty"), stage("dropped"), stage("late"), stage("proposed", { state: "proposed" })];
  const at = (stageId: string, phase: string, taskState: string, id: string) => facts({ taskId: id, phase, taskState, stage: { stageId, deliverable: stageId, shortName: stageId, dueOn: null }, delivery: null } as never);
  const map = (canReview: boolean) => buildGoalMap({ tasks: [at("over", "closed", "done", "1"), at("over", "cancelled", "cancelled", "2"), at("open", "closed", "done", "3"), at("open", "ready", "in_progress", "4"),
    at("dropped", "cancelled", "cancelled", "5"), at("late", "ready", "in_progress", "6"), at("proposed", "closed", "done", "7")], truncated: false,
    goals: [{ id: "g", outcome: "目标" }], stages, milestones: new Map([["over", { stageId: "over", dueOn: "2027-01-31" }], ["late", { stageId: "late", dueOn: "2026-11-30" }]]), reviews: new Map(),
    names: new Map(), measures: new Map(), roleTitles: new Map(), sessionRoles: new Map() } as unknown as GoalMapFacts, { ...reader(consumer), canReview }, "2026-12-02T00:00:00.000Z", "UTC", () => false);
  assert.deepEqual(map(true).stages.filter(item => item.reviewForYou).map(item => item.id).sort(), ["late", "over"]);
  assert.deepEqual(map(false).stages.filter(item => item.reviewForYou), []);
  assert.equal(map(true).stages.find(item => item.id === "over")!.statusLabel, "进行中", "the word for its state stays");
});
