/** At which of the five steps work stands, from the one row the list has of a Task, and that its page says the same step from the whole of it. */
import assert from "node:assert/strict";
import test from "node:test";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { GoalMapTask } from "../src/shared/goal-map";
import type { TeamMember } from "../src/shared/team";
import { atNow, flowOf, rowOf, tasksIn, toTakeUp, LEAD, longWait, standsAt, type Item, type Known, type Stopped } from "../src/shared/steps";
import { heldUp } from "../src/renderer/pages/team/heldUp";
import { withPast } from "../src/shared/team-day";
import { carded as cardsOf, stopWords } from "../src/shared/waiting";
import { stepsOf, type Facts } from "../src/renderer/pages/task/model";
import { meansOneOf, triedBy, type Among } from "../src/shared/who";
import { waitedFor, waitWords } from "../src/renderer/pages/team/handed";
import { colourOf, placeOf } from "../src/renderer/pages/goals/look";
import { withBack, type GoalMap } from "../src/shared/goal-map";

const minute = 60_000, now = Date.parse("2026-01-15T08:00:00.000Z"), ago = (minutes: number) => new Date(now - minutes * minute).toISOString();
/** One row of the service's list. `stage`: the last part of its time line. */
const row = (phase: string, more: Record<string, unknown> & { stage?: string; since?: string | null; before?: Array<{ stage: string; startedAt: string; id: string | null }> } = {}): LeaderWorkTask => {
  const { stage = phase, since = ago(10), before = [], ...rest } = more;
  const current = { stage, startedAt: since, endedAt: null, source: null, waitingFor: { kind: "unknown", id: null }, elapsedMs: null };
  return { kind: "task", taskId: "t1", title: "导出改版", currentRevisionId: "r1", taskState: "in_progress", owner: "role-dev", phase, responsible: { kind: "role", id: "role-dev", label: "" },
    assignment: { state: "accepted", targetKind: "owned", targetId: "s-dev", recipientActorId: null }, delivery: null, dependencies: [], pendingImpactCount: 0, queueHold: null, latestRun: null, sentBack: false,
    timing: { current, rounds: [{ number: 1, startedAt: ago(600), endedAt: null, elapsedMs: null, intervals: [...before.map(({ id, ...part }) => ({ ...part, endedAt: ago(1), source: null, waitingFor: { kind: "consumer", id } })), current] }] }, ...rest } as unknown as LeaderWorkTask;
};
const handed = (more: object = {}) => ({ deliveryId: "d1", taskRevisionId: "r1", technicalResult: "passed", consumer: "role-try", observationResult: null, observationActorId: null, ...more });
const sentBack = handed({ observationResult: "notUsed", observationActorId: "role-try" }), passed = handed({ observationResult: "used", observationActorId: "role-try" });

test("each phase of the list is one of the five steps, with what it waits for and whom", () => {
  const seen = (item: LeaderWorkTask) => { const { step, waits, by, from } = standsAt(item); return [step, waits, by, from]; };
  const todo = { taskState: "todo" as const };
  assert.deepEqual(seen(row("unassigned", { ...todo, assignment: null })), ["写清", "assign", LEAD, null]);
  assert.deepEqual(seen(row("awaiting_assignment", { ...todo, assignment: { state: "assigned", targetKind: "owned", targetId: "s-dev", recipientActorId: null } })), ["写清", "take", "s-dev", null]);
  assert.deepEqual(seen(row("ready", { ...todo, stage: "awaiting_run" })), ["写清", "turn", "s-dev", null]);
  assert.deepEqual(seen(row("running")), ["做", "work", "s-dev", null]);
  assert.deepEqual(seen(row("awaiting_delivery")), ["做", "hand", "s-dev", null]);
  assert.deepEqual(seen(row("unknown")), ["做", "unsure", "s-dev", null]);
  assert.deepEqual(seen(row("unassigned", { assignment: null })), ["写清", "assign", LEAD, null], "begun, and nobody has it any more: it is to be given to somebody all the same");
  assert.deepEqual(seen(row("rework", { sentBack: true, delivery: sentBack })), ["做", "again", "s-dev", "role-try"]);
  assert.deepEqual(seen(row("awaiting_acceptance", { delivery: handed(), responsible: { kind: "consumer", id: "role-try", label: "" } })), ["试", "try", "role-try", "s-dev"]);
  assert.deepEqual(seen(row("awaiting_release", { delivery: passed, responsible: { kind: "publisher", id: "role-ship", label: "" } })), ["上线", "release", "role-ship", "role-try"]);
  assert.deepEqual(seen(row("awaiting_close", { delivery: passed, responsible: { kind: "leader", id: null, label: "" } })), ["上线", "close", LEAD, "role-try"]);
  assert.deepEqual(seen(row("awaiting_live_use", { delivery: passed, responsible: { kind: "user", id: "me", label: "" }, liveUse: { by: "me", dueAt: ago(-60), where: "订单页" } })), ["真用过", "use", "me", "role-try"]);
  assert.equal(standsAt(row("running", { since: ago(7) })).since, ago(7));
});

test("sent back is what the service says was: not a Run that broke off, a check that failed or one who was stopped, unless it was sent back before that", () => {
  const seen = (phase: string, more: Record<string, unknown>) => { const at = standsAt(row(phase, more)); return [at.step, at.waits, at.back, at.why]; };
  const run = (state: string, stopped: object | null = null) => ({ latestRun: { runId: "x", state, stopped, sessionId: "s-dev" } }), failed = { delivery: handed({ technicalResult: "failed" }) }, asked = { by: "lead" };
  assert.deepEqual(seen("rework", { sentBack: true, delivery: sentBack }), ["做", "again", true, undefined]);
  assert.deepEqual(seen("rework", run("failed")), ["做", "again", false, undefined]);
  assert.deepEqual(seen("rework", failed), ["做", "again", false, "unsound"]);
  assert.deepEqual(seen("ready", run("interrupted", asked)), ["做", "again", false, undefined], "stopped, it is to be made again, and stands in no line");
  assert.deepEqual(seen("rework", { sentBack: true, ...run("failed"), delivery: handed({ taskRevisionId: "r0" }) }), ["做", "again", true, undefined], "given out again, which writes the Task anew, and that broke off");
  assert.deepEqual(seen("ready", { sentBack: true, ...run("interrupted", asked) }), ["做", "again", true, undefined]);
  assert.deepEqual(seen("running", { sentBack: true, ...run("running") }), ["做", "work", true, undefined], "being made again now, it is still one that was sent back");
  // A service from before it said so: all its rework is, as it was.
  for (const older of [undefined, null]) assert.deepEqual(seen("rework", { sentBack: older, ...run("failed") }), ["做", "again", true, undefined]);
});

test("what it waits for when it is another Task: that one, and whether it will ever be done", () => {
  const dependency = (more: object = {}) => ({ taskId: "t9", title: "测试库", state: "in_progress", currentRevisionId: "r", acceptanceSatisfied: false, ...more });
  const on = (...dependencies: object[]) => { const at = standsAt(row("blocked", { since: null, dependencies })); return [at.step, at.waits, at.by, at.task]; };
  assert.deepEqual(on(dependency()), ["做", "task", null, { id: "t9", title: "测试库", over: null }]);
  assert.deepEqual(on(dependency({ state: "cancelled" })), ["做", "task", LEAD, { id: "t9", title: "测试库", over: "cancelled" }]);
  assert.deepEqual(on(dependency({ state: "done" })), ["做", "task", LEAD, { id: "t9", title: "测试库", over: "done" }], "closed, and what was needed of it never came");
  assert.deepEqual(on(dependency(), dependency({ taskId: "t8", title: "旧库", state: "cancelled" }))[3], { id: "t8", title: "旧库", over: "cancelled" }, "the one nobody will finish comes first");
  assert.deepEqual(on(dependency({ acceptanceSatisfied: true, state: "done" }))[1], "held");
  assert.equal(standsAt(row("blocked", { taskState: "todo", dependencies: [dependency()] })).step, "写清");
  // Whose turn it is, is nobody's, or the lead's; who has it is told all the same, also where who sent it back is told in the place of that.
  const has = (more: object) => { const at = standsAt(row("blocked", { dependencies: [dependency()], ...more })); return [at.by, at.from, at.has]; };
  assert.deepEqual(has({}), [null, "s-dev", "s-dev"]); assert.deepEqual(has({ dependencies: [dependency({ state: "cancelled" })] }), [LEAD, "s-dev", "s-dev"]); assert.deepEqual(has({ sentBack: true, delivery: sentBack }), [null, "role-try", "s-dev"]);
  assert.deepEqual(has({ dependencies: [], queueHold: "budget_exhausted" }).slice(2), ["s-dev"]); assert.equal(has({ assignment: null })[2], undefined, "nobody has it"); assert.equal(standsAt(row("running")).has, undefined, "it is theirs to go on with: that is said already");
  assert.deepEqual([standsAt(row("awaiting_prerequisite", { delivery: passed, waitingTask: { taskId: "t9", state: "in_progress" } }))].map(at => [at.step, at.waits, at.task]), [["上线", "task", { id: "t9", title: null, over: null }]]);
});

/** One Task told twice: as its page reads it, and as the list has it. */
const day = (n: number) => `2026-01-0${n}T08:00:00.000Z`;
const whole = (more: { state?: string; [key: string]: unknown } = {}) => {
  const { state = "in_progress", ...rest } = more;
  return { task: { id: "t1", state, owner: "role-dev" }, revision: { id: "r1", createdAt: day(1), acceptance: "1. 甲" }, proposal: { consumer: "role-try", acceptanceMode: "independent_agent" }, deliveries: [], observations: [], closures: [], ...rest } as unknown as Facts;
};
const made = { id: "d1", taskRevisionId: "r1", technicalResult: "passed", createdAt: day(3) };
const said = (result: string, at = 4) => ({ deliveryId: "d1", observer: "role-try", createdAt: day(at), result });
const run = (state: string) => ({ latestRun: { runId: "x", state } }), tried = [{ stage: "awaiting_acceptance", startedAt: ago(50), id: "role-try" }], again = [...tried, { stage: "rework", startedAt: ago(40), id: null }];
const had = { state: "accepted", targetKind: "owned", targetId: "s-dev", recipientActorId: null }, halted = { latestRun: { runId: "x", state: "interrupted", stopped: { by: "lead" }, sessionId: "s-dev" } };
const twice: Array<[string, Facts, LeaderWorkTask, Partial<GoalMapTask>]> = [
  ["nobody was asked", whole({ state: "todo" }), row("unassigned", { taskState: "todo" }), { place: "not_started" }],
  ["begun, and nobody has it any more", whole(), row("ready", { assignment: null }), { place: "doing", again: "nobody" }],
  ["begun, given back, and waits for another Task", whole(), row("blocked", { assignment: null, dependencies: [{ taskId: "t9", title: "测试库", state: "in_progress", acceptanceSatisfied: false }] }), { place: "waiting_other" }],
  ["begun, given to nobody, and a Session of the person's own is at it", whole(), row("ready", { assignment: null }), { place: "doing", working: true }],
  ["sent back, and nobody has it any more", whole({ deliveries: [made], observations: [said("notUsed")] }), row("rework", { sentBack: true, assignment: null, delivery: sentBack }), { place: "rework" }],
  ["in a line", whole({ state: "todo" }), row("ready", { taskState: "todo" }), { place: "not_started" }],
  ["not begun, and waits for another Task", whole({ state: "todo" }), row("blocked", { taskState: "todo" }), { place: "waiting_other" }],
  ["at work", whole(), row("running", run("running")), { place: "doing" }],
  ["the Run is over and nothing handed over", whole(), row("awaiting_delivery", run("completed")), { place: "doing" }],
  ["nobody knows how the Run ended", whole(), row("unknown", run("unknown")), { place: "waiting_other" }],
  ["held in the middle", whole(), row("blocked"), { place: "waiting_other" }],
  ["the Run broke off", whole(), row("rework", run("failed")), { place: "doing", again: "broke" }],
  ["the check failed", whole({ deliveries: [{ ...made, technicalResult: "failed" }] }), row("rework", { delivery: handed({ technicalResult: "failed" }) }), { place: "doing", again: "check" }],
  ["stopped", whole(), row("ready", halted), { place: "doing", again: "broke" }],
  ["stopped, taken before it began", whole(), row("unassigned", { ...halted, assignment: { ...had, taskRevisionId: "r0" } }), { place: "doing", again: "broke" }],
  ["stopped, begun out of a line and not taken", whole(), row("awaiting_assignment", { ...halted, assignment: { ...had, state: "assigned" } }), { place: "doing", again: "broke" }],
  ["stopped, and taken back", whole(), row("ready", { ...halted, assignment: { ...had, state: "released" } }), { place: "doing", again: "nobody" }],
  ["stopped, and given to another, who has not taken it", whole(), row("awaiting_assignment", { ...halted, assignment: { ...had, state: "assigned", targetId: "s-else" } }), { place: "doing" }],
  ["held in the line of who is to have it", whole(), row("unassigned", { assignment: { ...had, taskRevisionId: "r0" }, sessionLine: { sessionId: "s-dev", state: "suspended" } }), { place: "doing", again: "nobody" }],
  ["reworded, and to be given out anew", whole(), row("unassigned", { assignment: { ...had, taskRevisionId: "r0" } }), { place: "doing", again: "nobody" }],
  ["to be made again, and nothing says why", whole(), row("rework"), { place: "doing", again: "redo" }],
  ["the pull request of a person's own Session was merged, and nothing handed in", whole(), row("ready", { assignment: null, ownSessionLeft: { why: "merged", at: ago(5) } }), { place: "doing", again: "merged" }],
  ["the same, and its check had failed", whole({ deliveries: [{ ...made, technicalResult: "failed" }] }), row("rework", { assignment: null, delivery: handed({ technicalResult: "failed" }), ownSessionLeft: { why: "merged", at: ago(5) } }), { place: "doing", again: "merged" }],
  ["a person's own Session cannot go on", whole(), row("ready", { assignment: null, ownSessionLeft: { why: "stuck", at: ago(5) } }), { place: "doing", again: "stuck" }],
  ["sent back, and only reworded since", whole({ revision: { id: "r2", createdAt: day(5), acceptance: "1. 甲" }, deliveries: [made], observations: [said("failed")] }), row("unassigned", { sentBack: true, currentRevisionId: "r2", assignment: { ...had, taskRevisionId: "r1" }, delivery: handed() }), { place: "rework" }],
  ["sent back, given out again, and that Run broke off", whole({ revision: { id: "r2", createdAt: day(5), acceptance: "1. 甲" }, deliveries: [made], observations: [said("failed")] }), row("rework", { sentBack: true, currentRevisionId: "r2", ...run("failed"), delivery: handed() }), { place: "rework" }],
  ["sent back, and at work on it by a new Run", whole({ revision: { id: "r2", createdAt: day(5), acceptance: "1. 甲" }, deliveries: [made], observations: [said("failed")] }), row("running", { sentBack: true, currentRevisionId: "r2", ...run("running"), delivery: handed() }), { place: "doing", working: true }],
  ["handed over", whole({ deliveries: [made] }), row("awaiting_acceptance", { delivery: handed() }), { place: "waiting_other" }],
  ["handed over, and the Turn it was done in still ends", whole({ deliveries: [made] }), row("running", { ...run("running"), stage: "awaiting_acceptance", delivery: handed() }), { place: "doing" }],
  ["handed over, and held by something else since", whole({ deliveries: [made] }), row("blocked", { delivery: handed(), before: tried }), { place: "waiting_other" }],
  ["handed over, and another Run goes on", whole({ deliveries: [made] }), row("running", { ...run("running"), delivery: handed(), before: tried }), { place: "doing" }],
  ["sent back", whole({ deliveries: [made], observations: [said("notUsed")] }), row("rework", { sentBack: true, delivery: sentBack }), { place: "rework" }],
  ["sent back by who was asked, and somebody else found it good since", whole({ deliveries: [made], observations: [said("notUsed"), { ...said("used", 5), observer: "role-else" }] }), row("rework", { sentBack: true, consumerAnswer: "notUsed", delivery: handed({ observationResult: "used", observationActorId: "role-else" }) }), { place: "rework" }],
  ["sent back by a step of its Flow, and another step let it pass since", whole({ proposal: { consumer: "role-try", acceptanceMode: "independent_agent", flowName: "改代码" }, deliveries: [made], observations: [said("failed"), { ...said("used", 5), observer: "role-else" }] }),
    row("rework", { sentBack: true, flowSteps: [{ name: "试", state: "failed", required: true, actorId: "role-try" }, { name: "架构", state: "passed", required: true, actorId: "role-else" }], delivery: handed({ observationResult: "used", observationActorId: "role-else" }) }), { place: "rework" }],
  ["sent back, and at work on it", whole({ deliveries: [made], observations: [said("failed")] }), row("running", { sentBack: true, ...run("running"), delivery: handed({ observationResult: "failed" }), before: again }), { place: "doing" }],
  ["sent back by a step of its Flow, let pass by another since, and somebody is at it before a new Run", whole({ proposal: { consumer: "role-else", acceptanceMode: "independent_agent", flowName: "改代码" }, deliveries: [made], observations: [said("failed"), { ...said("used", 5), observer: "role-else" }], completion: { boundary: "merged", pullRequest: 12, fact: { state: "not_merged" } } }),
    row("rework", { sentBack: true, flowSteps: [{ name: "试", state: "failed", required: true, actorId: "role-try" }, { name: "架构", state: "passed", required: true, actorId: "role-else" }], delivery: handed({ observationResult: "used", observationActorId: "role-else" }) }), { place: "doing", working: true }],
  ["reworded since it was handed over, and with nobody", whole({ deliveries: [{ ...made, taskRevisionId: "r0" }] }), row("ready", { assignment: null, delivery: handed({ taskRevisionId: "r0" }), before: tried }), { place: "doing", again: "nobody" }],
  ["reworded since it was handed over", whole({ deliveries: [{ ...made, taskRevisionId: "r0" }] }), row("ready", { delivery: handed({ taskRevisionId: "r0" }), before: tried }), { place: "doing" }],
  ["accepted, not merged", whole({ deliveries: [made], observations: [said("used")], completion: { boundary: "merged", pullRequest: 12, fact: { state: "not_merged" } } }), row("awaiting_close", { delivery: passed }), { place: "waiting_other" }],
  ["somebody else found it good, and who is to try it has not said, while another Run goes on", whole({ deliveries: [made], observations: [{ ...said("used"), observer: "role-else" }] }), row("running", { ...run("running"), delivery: handed({ observationResult: "used", observationActorId: "role-else" }), before: tried }), { place: "doing" }],
  ["somebody else found it good, and something holds it", whole({ deliveries: [made], observations: [{ ...said("used"), observer: "role-else" }] }), row("blocked", { pendingImpactCount: 1, delivery: handed({ observationResult: "used", observationActorId: "role-else" }), before: tried }), { place: "waiting_other" }],
  ["found good though its check had failed: it cannot be closed, and is to be handed over anew", whole({ deliveries: [{ ...made, technicalResult: "failed" }], observations: [said("used")] }), row("awaiting_close", { delivery: handed({ technicalResult: "failed", observationResult: "used", observationActorId: "role-try" }) }), { place: "waiting_other" }],
  ["waits to be used", whole({ deliveries: [made], observations: [said("used")], completion: { boundary: "used", handedOver: { handedOverAt: day(5) }, liveUse: { plan: { by: "someone", dueAt: day(9), where: "订单页" }, records: [] } } }), row("awaiting_live_use", { delivery: passed }), { place: "handed_over" }],
];
for (const [name, detail, item, standing] of twice) test(`the list and the Task's page have it at the same step: ${name}`, () => {
  const place = { id: "t1", waitingOn: null, forYou: false, ...standing } as GoalMapTask, steps = stepsOf(detail, "me", id => id, null, place, null, "Asia/Shanghai", rowOf(item, place, false));
  const flow = flowOf([task("t1", item)], [], { ...known, map: new Map([["t1", place]]) }, now);
  const line = [...flow.long, ...flow.fine, ...flow.rest][0]!, step = steps.find(step => step.state === "now");
  assert.equal(line.step, step?.name);
  // What the list says was sent back is 返工 there, and nothing else is; of what came to nothing without that, both say the same.
  if (step?.name === "做") assert.equal(/返工$/.test(step.note), line.back);
  if (standing.place === "rework") assert.deepEqual([line.back, placeOf(place)], [true, "返工"]);
  if (standing.again) {
    const words = waitWords(line, null, () => undefined, false);
    assert.deepEqual([step!.note, step!.tone, placeOf(place)], [["nobody", "merged", "stuck"].includes(standing.again) ? words : `role-dev，${words}`, "still", words]);
  }
  // In a colour of its own only while somebody is at it.
  if (standing.place === "rework") assert.equal(step!.tone, "still");
});
test("sent back and not handed over again, it is 返工 also while somebody makes it again; whom it waits for is said instead, and the colour stays", () => {
  const marked = (place: string, more: Record<string, unknown> = {}) =>
    withBack({ tasks: [{ id: "t1", place, forYou: false, closed: false, waitingOn: null, ...more }, { id: "t2", place: "doing" }] } as unknown as GoalMap, ["t1"]).tasks;
  const said = (place: string, more?: Record<string, unknown>) => placeOf(marked(place, more)[0]!);
  assert.deepEqual([said("doing"), said("rework"), said("not_started"), said("doing", { again: "broke" }), said("doing", { again: "nobody" }), said("doing", { again: "broke", stopped: "连不上模型" })], Array(6).fill("返工"));
  assert.deepEqual([said("waiting_you"), said("waiting_other"), said("handed_over"), said("used")], ["等你", "等别人", "交了，还没真用", "真用过"]);
  // Counted and coloured among those of its own place, as before.
  assert.deepEqual([colourOf(marked("doing")[0]!), colourOf(marked("rework")[0]!)], ["doing", "rework"]);
  assert.equal(placeOf(marked("doing")[1]!), "在做", "nobody sent that one back");
});
test("what a person's own Session left to the lead waits for the lead, at 做: it is not to be given to anybody, and waits since it was left", () => {
  const left = (why: string, minutes: number) => task(why, row("ready", { assignment: null, since: ago(600), ownSessionLeft: { why, at: ago(minutes) } }));
  const flow = flowOf([left("merged", 5), left("stuck", 45)], [], { ...known, made: new Set(["merged"]) }, now), seen = (items: Item[]) => items.map(({ taskId, step, waits, by, from, going, since }) => [taskId, step, waits, by, from, going, since]);
  assert.deepEqual(seen(flow.fine), [["merged", "做", "lead", LEAD, null, false, ago(5)]], "that the lead talks about it is not that it is being made");
  assert.deepEqual(seen(flow.long), [["stuck", "做", "lead", LEAD, null, false, ago(45)]]);
  assert.deepEqual([...flow.fine, ...flow.long].map(item => waitWords(item, null, () => undefined, false)), ["PR 已经合了，等统筹收", "会话做不下去，等统筹定"]);
  assert.deepEqual([...flow.fine, ...flow.long].map(item => waitWords(item, { name: "小周", it: "它" }, () => undefined, false)), ["PR 已经合了，等小周收", "会话做不下去，等小周定"]);
  assert.deepEqual(flow.steps.map(step => [step.name, step.count, step.unasked]), [["写清", 0, 0], ["做", 2, 0], ["试", 0, 0], ["上线", 0, 0]]);
  // Not told since when, it is not said to wait too long.
  const untold = flowOf([task("merged", row("ready", { assignment: null, since: ago(600), ownSessionLeft: { why: "merged", at: null } }))], [], known, now); assert.deepEqual([untold.long.length, seen(untold.fine)], [0, [["merged", "做", "lead", LEAD, null, false, null]]]);
  // Read a moment before the list, the map still has the Session at it.
  const before = new Map([["merged", { id: "merged", place: "doing", working: true } as GoalMapTask]]);
  assert.deepEqual(seen(flowOf([left("merged", 5)], [], { ...known, map: before }, now).fine), [["merged", "做", "lead", LEAD, null, false, ago(5)]]);
  // Somebody else was asked something on it: for that it waits, as the map has it.
  const asked = new Map([["merged", { id: "merged", place: "waiting_other", waitingOn: "独立体验", waitingTaskId: null, since: ago(2) } as GoalMapTask]]);
  assert.deepEqual(seen(flowOf([left("merged", 45)], [], { ...known, map: asked }, now).fine), [["merged", "做", "answer", null, LEAD, false, ago(2)]]);
  // Sent back it is 返工, and what a person handed back is to be looked at first.
  const back = standsAt(row("rework", { assignment: null, sentBack: true, delivery: sentBack, ownSessionLeft: { why: "merged", at: ago(5) } })); assert.deepEqual([back.waits, back.back], ["again", true]);
  assert.equal(standsAt(row("ready", { assignment: null, personalHandoff: { state: "submitted", recipientActorId: "小林", version: 3, taskRevisionId: "r1", reviewBy: "小周" }, ownSessionLeft: { why: "merged", at: ago(5) } })).waits, "check");
  // Given to somebody since, it is theirs.
  assert.deepEqual([standsAt(row("ready", { ownSessionLeft: { why: "merged", at: ago(5) } })).by, standsAt(row("ready", { assignment: null, ownSessionLeft: null })).waits], ["s-dev", "assign"]);
});
test("who stands still is in the lists wherever that is, also at a Task that waits for its day of use", () => {
  const use = task("use", row("awaiting_live_use", { delivery: passed, liveUse: { by: "小林", dueAt: ago(-3000), where: "订单页" } })), stop = (minutes: number) => [{ id: "s1", memberId: "m1", since: ago(minutes), taskId: "use", cause: "连不上模型" }];
  const at = (minutes: number, more: Partial<Known> = {}) => { const flow = flowOf([use], stop(minutes), { ...known, ...more }, now); return [flow.long, flow.fine, flow.rest].map(items => items.length); };
  assert.deepEqual([at(3), at(200), at(200, { again: () => ({ at: ago(-60), by: "lead" }) })], [[0, 1, 0], [1, 0, 0], [0, 1, 0]]);
});
test("accepted with no pull request to merge, the page has no step for it any more: until it is closed the list has it at the last before real use", () => {
  const steps = stepsOf(whole({ deliveries: [made], observations: [said("used")] }), "me", id => id, null, null, null, "Asia/Shanghai", null);
  assert.deepEqual(steps.map(step => step.state), ["done", "done", "done"]);
  assert.equal(standsAt(row("awaiting_close", { delivery: passed })).step, "上线");
});

test("handed over while a Run goes on or something holds it: it is tried from when it was handed over, by who is to try it", () => {
  const { since, by, waits } = standsAt(row("blocked", { since: null, delivery: handed(), before: tried }));
  assert.deepEqual([since, by, waits], [null, "role-dev", "held"], "what holds it is what it waits for");
  const going = standsAt(row("running", { delivery: handed(), before: tried }));
  assert.deepEqual([going.since, going.by, going.from, going.waits], [ago(50), "role-try", "s-dev", "try"]);
});

test("nobody was written down to try it: the service names the role that made it, and that one is not asked to try its own", () => {
  const nobody = { delivery: handed({ consumer: null }), before: tried.map(part => ({ ...part, id: "role-dev" })) }, by = (item: LeaderWorkTask) => { const at = standsAt(item); return [at.waits, at.by, at.from]; };
  assert.deepEqual(by(row("awaiting_acceptance", nobody)), ["try", null, "s-dev"]);
  assert.deepEqual(by(row("running", nobody)), ["try", null, "s-dev"], "the same while the Turn it was made in still ends");
  assert.deepEqual(by(row("awaiting_acceptance", { ...nobody, responsible: { kind: "session", id: "s-dev", label: "" } })), ["try", null, "s-dev"]);
  assert.deepEqual(by(row("awaiting_acceptance", { delivery: handed() })), ["try", "role-try", "s-dev"], "somebody was, and need not be waited for: it is known who");
});

test("not to be tried yet: before a release, or before another Task, it waits for that and not for who is to try it", () => {
  const before = (more: object) => { const at = standsAt(row("awaiting_acceptance", { since: ago(60), delivery: handed(), responsible: { kind: "consumer", id: "role-try", label: "" }, ...more })); return [at.step, at.waits, at.by, at.why, at.task?.id]; };
  const convention = (readiness: string) => ({ acceptanceConvention: { acceptanceTarget: "named_agent", acceptancePrecondition: "release", readiness, namedAgent: null, preconditionMark: null, preconditionVoided: [] } });
  assert.deepEqual(before(convention("waiting_precondition")), ["试", "held", "role-dev", "release", undefined]);
  assert.deepEqual(before(convention("ready")), ["试", "try", "role-try", undefined, undefined]);
  assert.deepEqual(before({ responsible: { kind: "task", id: "t9", label: "" } }), ["试", "task", null, undefined, "t9"]);
  assert.deepEqual(before({ responsible: { kind: "publisher", id: "role-ship", label: "" } }), ["试", "held", "role-ship", "release", undefined], "written down as waiting for who brings it out");
});

test("sent back: since it was, by who did it; where neither is told, neither is said", () => {
  const at = (more: Record<string, unknown>) => { const { since, from, back } = standsAt(row("rework", more)); return [since, from, back]; };
  assert.deepEqual(at({ sentBack: true, delivery: sentBack }), [ago(10), "role-try", true]);
  // Bad in real use: the time line still stands at the day it was accepted, by who tried it.
  assert.deepEqual(at({ stage: "awaiting_acceptance", since: ago(2880), sentBack: true, delivery: passed }), [null, null, true]);
  // Who was asked said no, and somebody else yes after that.
  assert.deepEqual(at({ stage: "awaiting_acceptance", since: ago(5), sentBack: true, consumerAnswer: "notUsed", before: again, delivery: handed({ observationResult: "used", observationActorId: "role-else" }) }), [ago(40), "role-try", true]);
});

test("found good though its check had failed: to be handed over anew by who made it, which is no question asked of the lead", () => {
  const map = new Map([place("a", { place: "waiting_other", waitingOn: "统筹", since: ago(60) })]), unsound = handed({ technicalResult: "failed", observationResult: "used", observationActorId: "role-try" });
  for (const phase of ["awaiting_close", "awaiting_release", "awaiting_prerequisite"]) {
    const [item] = flowOf([task("a", row(phase, { since: ago(60), delivery: unsound }))], [], { ...known, map }, now).long;
    assert.deepEqual([item?.step, item?.waits, item?.by, item?.back, waitWords(item!, it, () => undefined, true)], ["做", "again", "s-dev", false, "检查没过，等重交"], phase);
  }
});

test("sent back, standing still, and asked of the person: it is theirs, for nobody else can move it on; answered, it is to be made again", () => {
  const stop: Stopped = { id: "x", memberId: "seat-dev", since: ago(30), cause: "failed", taskId: "a" }, back = row("rework", { since: ago(60), sentBack: true, delivery: sentBack });
  const seen = (more: Partial<Known>, at = back) => { const { long, fine, back } = flowOf([task("a", at)], [stop], { ...known, ...more }, now), item = [...long, ...fine][0]!; return [item.yours, item.asked, item.since, !!item.stop, back, waitWords(item, it, () => undefined, true)]; };
  const carded = new Map([["a", ago(25)]]), yours = (minutes: number) => new Map([place("a", { place: "waiting_you", since: ago(minutes) })]);
  assert.deepEqual([seen({ carded, map: yours(20) }), seen({ map: yours(20) }), seen({ carded })], [[true, true, ago(20), true, 1, "等你定"], [true, undefined, ago(20), true, 1, "等你定"], [true, true, ago(25), true, 1, "等你定"]],
    "since they were asked, as with all that is theirs");
  assert.equal(seen({ map: new Map([place("a", { forYou: true })]) })[2], null, "where that is not told, not since it stopped");
  // By the same half hour as the rest of theirs, however long it stands still.
  assert.deepEqual([20, 40].map(minutes => { const { long, fine } = flowOf([task("a", back)], [{ ...stop, since: ago(120) }], { ...known, map: yours(minutes) }, now); return [long.length, fine.length, [...long, ...fine].map(toTakeUp)]; }), [[0, 1, [true]], [1, 0, [true]]]);
  // Making it again broke off: to the map it is to be made again and nothing else. That they are asked, and since when, the card alone tells.
  assert.deepEqual([20, 40].map(minutes => { const { long, fine } = flowOf([task("a", back)], [{ ...stop, since: ago(120) }], { ...known, map: new Map([place("a", { place: "rework", since: ago(120) })]), carded: new Map([["a", ago(minutes)]]) }, now); return [long.map(each => each.since), fine.map(each => each.since)]; }), [[[], [ago(20)]], [[ago(40)], []]]);
  assert.deepEqual(seen({}), [false, undefined, ago(30), true, 1, "返工"]);
  assert.deepEqual(seen({ carded }, row("running", { since: ago(60) })), [false, undefined, ago(30), true, 0, stopWords("failed")], "not sent back: that it stands still is what is said of it");
});

test("since when the person is asked of a Task is when the first of what is still asked was", () => {
  const item = (kind: string, taskId: string | null, minutes: number) => ({ kind, taskId, at: ago(minutes) }), of = (...items: object[]) => [...cardsOf({ items } as unknown as Parameters<typeof cardsOf>[0])];
  assert.deepEqual(of(item("decision_request", "a", 5), item("task_question", "a", 40), item("decision_request", "a", 20), item("task_question", "b", 1), item("decision_request", null, 90), item("role_proposal", "c", 90)), [["a", ago(40)], ["b", ago(1)]]);
  assert.deepEqual([...cardsOf(null)], []);
});

test("given to a person after it was taken back from a Session: the person has it, and nobody is asked anything", () => {
  const released = { state: "released", targetKind: "owned", targetId: "s-dev", recipientActorId: null }, hand = { state: "accepted", recipientActorId: "小林", version: 1, taskRevisionId: "r1" };
  const flow = flowOf([task("a", row("ready", { since: ago(60), assignment: released, personalHandoff: hand }))], [], { ...known, map: new Map([place("a", { place: "waiting_other", waitingOn: "小林", since: ago(60) })]) }, now);
  assert.deepEqual([flow.long.length, flow.fine.map(item => [item.waits, item.by])], [0, [["turn", "小林"]]]);
  assert.equal(standsAt(row("ready", { assignment: null, personalHandoff: { ...hand, state: "submitted", reviewBy: "小周" } })).from, "小林", "handed in by them");
});

test("being made is what a Turn of who has it says; the map, read before, does not know that it began or that it is over", () => {
  const item = task("a", row("rework", { since: ago(60), sentBack: true, delivery: sentBack })), stale = new Map([place("a", { working: true })]);
  const seen = (more: Partial<Known>) => { const { long, fine } = flowOf([item], [], { ...known, ...more }, now); return [long.length, [...long, ...fine][0]!.going]; };
  assert.deepEqual(seen({ made: new Set(["a"]) }), [0, true]);
  const byTurns = (more: Partial<Known>, at = item) => flowOf([at], [], { ...known, ...more }, now).fine[0]?.byTurns, trying = task("a", row("awaiting_acceptance", { delivery: handed() }));
  assert.deepEqual([byTurns({ made: new Set(["a"]) }), byTurns({ map: stale }), byTurns({ map: stale, made: new Set(["a"]) }), byTurns({ tried: new Set(["a"]) }, trying), byTurns({}, trying)], [true, undefined, undefined, true, undefined], "what only the Turns of the day tell");
  assert.deepEqual(seen({ map: stale }), [0, true], "nothing says otherwise");
  assert.deepEqual(seen({ map: stale, away: id => id === "s-dev" }), [1, false], "that Session rests");
  // The map has a Run whose end is not known down as at work: it is not said that somebody is at it.
  const unsure = flowOf([task("a", row("unknown", { since: ago(60) }))], [], { ...known, map: stale }, now).fine[0]!;
  assert.deepEqual([unsure.going, waitWords(unsure, it, () => undefined, false)], [false, "说不准做没做完"]);
});

test("waiting for another Task before it is tried: once that one is over the service names nobody, and the lead is to say who is next", () => {
  // Done or dropped, and since when: the row says neither.
  const ended = (more: object = {}) => { const item = row("awaiting_acceptance", { since: ago(300), delivery: handed(), responsible: { kind: "unknown", id: null, label: "" }, ...more }); item.timing.current.waitingFor = { kind: "leader", id: null }; return item; };
  const flow = flowOf([task("a", ended())], [], known, now), [item] = flow.long;
  assert.deepEqual([flow.long.length, item?.step, item?.waits, item?.by, item?.since, waitWords(item!, it, () => undefined, true)], [1, "试", "held", LEAD, null, "等的那件结束了"]);
  // Who is to try it is named by the Task: theirs, and since when it could be tried is not told.
  const theirs = flowOf([task("a", ended({ responsible: { kind: "consumer", id: "role-try", label: "" } }))], [], known, now);
  assert.deepEqual([theirs.long.length, theirs.fine.map(each => [each.waits, each.by, each.since])], [0, [["try", "role-try", null]]]);
  // Named by the Task, and the other one still open.
  const open = ended({ responsible: { kind: "consumer", id: "role-try", label: "" } }); open.timing.current.waitingFor = { kind: "task", id: "t9" };
  assert.deepEqual([standsAt(open).waits, standsAt(open).task?.id], ["task", "t9"]);
});

test("what had to come before it was tried has come: it is waited for since then, not since it was handed over", () => {
  const marked = (more: object = {}) => ({ delivery: handed(), acceptanceConvention: { acceptancePrecondition: "release", readiness: "ready", preconditionMark: { markId: "m", actorId: "role-ship", evidence: "", markedAt: ago(5), satisfiedAt: ago(6), ...more } } });
  const at = (more: object = {}) => standsAt(row("awaiting_acceptance", { since: ago(300), responsible: { kind: "consumer", id: "role-try", label: "" }, ...marked(more) }));
  assert.deepEqual([at().waits, at().since, at({ markedAt: ago(400) }).since], ["try", ago(5), ago(300)]);
  assert.equal(flowOf([task("a", row("awaiting_acceptance", { since: ago(300), ...marked() }))], [], { ...known, map: new Map([place("a", { place: "waiting_you", forYou: true, since: ago(300) })]) }, now).fine[0]?.since, ago(5), "the person's own as well: the map counts from the handing over");
  // Also while the Turn it was made in still ends.
  assert.equal(standsAt(row("running", { ...marked(), before: tried })).since, ago(5));
  const held = standsAt(row("awaiting_delivery", { delivery: handed(), before: tried, acceptanceConvention: { acceptancePrecondition: "release", readiness: "waiting_precondition" } }));
  assert.deepEqual([held.step, held.waits, held.why, held.by], ["试", "held", "release", "role-dev"]);
});

test("a Task in a Flow is sent back by the step that sent it back, whoever else found it good", () => {
  const step = (checkId: string, state: string, actorId: string, required = true) => ({ checkId, required, verdict: false, state, actorId, sessionId: null, observationId: null });
  const at = (arch: string, more: Record<string, unknown> = {}, phase = "rework") => standsAt(row(phase, { consumerAnswer: "failed", sentBack: true, delivery: handed({ observationResult: "notUsed", observationActorId: "role-arch" }), flowSteps: [step("看", "failed", "role-look", false), step("试", "passed", "role-try"), step("架构", arch, "role-arch")], ...more }));
  for (const state of ["changes", "reject", "failed"]) assert.deepEqual([at(state).from, at(state).back], ["role-arch", true], state);
  assert.equal(at("changes", { delivery: handed({ observationResult: "used", observationActorId: "role-try" }) }).from, "role-arch", "who tried it spoke last");
  // Put before the person to decide, and held by something else: nothing was sent back, and it is still being tried.
  const owner = at("owner", { consumerAnswer: null, sentBack: false, before: tried, pendingImpactCount: 1 }, "blocked");
  assert.deepEqual([owner.step, owner.back], ["试", false]);
  // One it need not pass says it cannot be used: the service has it as sent back all the same.
  const look = (phase: string) => standsAt(row(phase, { sentBack: true, delivery: handed({ observationResult: "failed", observationActorId: "role-look" }), flowSteps: [step("看", "failed", "role-look", false), step("试", "waiting", "role-try")] }));
  assert.deepEqual(["rework", "running"].map(phase => [look(phase).step, look(phase).from, look(phase).back]), [["做", "role-look", true], ["做", "role-look", true]]);
  // Each step says in which Session it is waited for.
  const waits = (actorId: string) => standsAt(row("awaiting_acceptance", { delivery: handed(), responsible: { kind: "consumer", id: actorId, label: "" }, flowSteps: [{ ...step("试", "passed", "agent-tester"), sessionId: "s-try" }, { ...step("架构", "waiting", "agent-arch"), sessionId: "s-arch" }] })).by;
  assert.deepEqual([waits("agent-arch"), waits("me")], ["s-arch", "me"]);
});

/** Whom it waits for, one of the team. */
const it = { name: "独立体验", it: "它" };
const known: Known = { map: new Map(), carded: new Map(), tried: new Set(), made: new Set(), away: () => false, today: "2026-01-15", dayOf: at => new Date(at).toISOString().slice(0, 10) };
test("at a try the Task's page says whom 协作 says it waits for, not whom the lead wrote of it", () => {
  const place = { id: "t1", place: "waiting_other", waitingOn: "统筹", waitingTaskId: null, forYou: false } as GoalMapTask;
  const note = (tried?: string | null) => stepsOf(whole({ deliveries: [made] }), "me", id => id, null, place, null, "Asia/Shanghai", null, null, tried).find(step => step.state === "now")!.note;
  assert.deepEqual([note("开发乙"), note(null), note(undefined)], ["等开发乙", "还没人试", "等统筹"]);
});

test("whom a try waits for: one of the team by their name, a role of two seats as the map calls it, and nobody where it is who made it", () => {
  const member = (id: string, name: string, roleId: string) => ({ id, name, roleId, sessionIds: [`s-${id}`] }) as unknown as TeamMember;
  const members = [member("a", "开发甲", "dev"), member("b", "验收甲", "try"), member("c", "验收乙", "try")];
  const among = { actorId: "me", members, lead: undefined, signs: new Map<string, string>(), onFile: null, nameOf: () => null, calledSo: (name: string | null | undefined) => members.find(each => each.name === name) ?? null, owned: null };
  const who = (by: string | null, heard: string | null = null) => { const found = triedBy(among, { by, from: "s-a" }, { place: "waiting_other" }, heard); return found && (found.name ?? found.it); };
  assert.equal(who("s-b", "统筹"), "验收甲");
  assert.deepEqual([who("try", "独立体验"), who("try")], ["独立体验", "对方"]);
  // Who made it, by their role or as the map has them where whoever was asked cannot; and the one here, who cannot.
  assert.deepEqual([who("dev", "开发"), who("outsider", "开发甲"), who("me"), who(null)], [null, null, null, null]);
});

const task = (id: string, item: LeaderWorkTask) => ({ id, title: id, at: standsAt(item) });
const place = (id: string, more: Partial<GoalMapTask>): [string, GoalMapTask] => [id, { id, place: "doing", since: null, waitingOn: null, waitingTaskId: null, forYou: false, ...more } as GoalMapTask];

test("waited too long is half an hour with nobody at it; what was taken up only says how long", () => {
  assert.equal(longWait, 30 * minute);
  const long = (item: LeaderWorkTask, more: Partial<Known> = {}) => flowOf([task("a", item)], [], { ...known, ...more }, now).long.length === 1;
  const hour = { since: ago(60) }, trying = row("awaiting_acceptance", { ...hour, delivery: handed() });
  assert.equal(long(trying), true);
  assert.equal(long(row("awaiting_acceptance", { since: ago(30), delivery: handed() })), false, "the half hour itself is still in time");
  assert.equal(long(row("awaiting_acceptance", { since: ago(31), delivery: handed() })), true);
  assert.equal(long(trying, { tried: new Set(["a"]) }), false, "somebody is trying it");
  for (const phase of ["awaiting_assignment", "rework", "awaiting_delivery", "awaiting_release", "awaiting_close"]) assert.equal(long(row(phase, hour)), true, phase);
  assert.equal(long(row("rework", hour), { map: new Map([place("a", { working: true })]) }), false, "being made again");
  for (const phase of ["running", "unknown", "ready"]) assert.equal(long(row(phase, hour)), false, phase);
  assert.equal(long(row("unassigned", { ...hour, taskState: "todo", assignment: null })), false, "nobody was asked for it: nothing was handed on");
  assert.equal(long(row("unassigned", { ...hour, assignment: null })), true, "begun, and nobody has it");
  assert.equal(long(row("awaiting_close", { since: null })), false, "since when is not known: not said to be too long");
});

test("held by another Task it has not waited too long, unless that one is never going to be done: then the lead is to see to it", () => {
  const on = (state: string) => flowOf([task("a", row("blocked", { since: ago(600), dependencies: [{ taskId: "t9", title: "测试库", state, acceptanceSatisfied: false }] }))], [], known, now);
  assert.deepEqual([on("in_progress").long.length, on("in_progress").fine.length], [0, 1]);
  for (const state of ["cancelled", "done"]) assert.deepEqual(on(state).long.map(item => [item.by, item.over]), [[LEAD, true]], state);
  assert.equal(flowOf([task("a", row("blocked", { since: null, dependencies: [{ taskId: "t9", title: "测试库", state: "cancelled", acceptanceSatisfied: false }] }))], [], known, now).long.length, 1, "also with no time told");
});

test("real use has waited too long once the day it was agreed for is over, and is no wait before", () => {
  const use = (dueAt: string | null) => flowOf([task("a", row("awaiting_live_use", { since: ago(9000), delivery: passed, ...dueAt ? { liveUse: { by: "someone", dueAt, where: "订单页" } } : {} }))], [], known, now);
  assert.deepEqual([use(ago(-600)).long.length, use(ago(-600)).toUse], [0, 1]);
  assert.equal(use(ago(120)).long.length, 0, "the same day");
  assert.deepEqual(use(ago(1500)).long.map(item => item.since), [ago(1500)], "counted from when it was to be used");
  assert.equal(use(null).long.length, 0, "agreed with nobody");
});

test("what waits for the person is theirs, wherever it stands, and is counted from when it was asked", () => {
  const item = task("a", row("running", { since: ago(300) }));
  const asked = flowOf([item], [], { ...known, map: new Map([place("a", { place: "waiting_you", forYou: true, since: ago(52) })]) }, now);
  assert.deepEqual(asked.long.map(each => [each.yours, each.since, each.step]), [[true, ago(52), "做"]]);
  assert.equal(flowOf([item], [], { ...known, carded: new Map([["a", ago(20)]]) }, now).fine[0]?.yours, true, "the map does not say so yet: the card of it does, and since when");
  assert.deepEqual([20, 40].map(minutes => { const { long, fine } = flowOf([item], [], { ...known, carded: new Map([["a", ago(minutes)]]) }, now); return [long.map(each => each.since), fine.map(each => each.since)]; }), [[[], [ago(20)]], [[ago(40)], []]]);
  const other = flowOf([item], [], { ...known, map: new Map([place("a", { place: "waiting_other", waitingOn: "小林", since: ago(45) })]) }, now).long[0]!;
  assert.deepEqual([other.waits, other.by, other.since, other.yours], ["answer", null, ago(45), false], "a question asked of somebody else"); assert.equal(other.from, "s-dev", "by who has the work");
});

test("who stands still is always listed, from when it stopped, on the line of the Task it stopped in; at the top when it was at none", () => {
  const stop = (more: Partial<Stopped>): Stopped => ({ id: "s1", memberId: "m1", since: ago(13), taskId: "a", ...more });
  const flow = flowOf([task("a", row("running", { since: ago(300) })), task("b", row("awaiting_close", { since: ago(500) }))], [stop({}), stop({ id: "s2", memberId: "m2", taskId: null })], known, now);
  assert.deepEqual(flow.long.map(item => [item.key, item.taskId, item.step, item.since, item.stop?.memberId]), [["s2", null, null, ago(13), "m2"], ["b", "b", "上线", ago(500), undefined], ["a", "a", "做", ago(13), "m1"]]);
  assert.deepEqual(flowOf([], [stop({ taskId: "gone" })], known, now).long.map(item => [item.key, item.taskId]), [["s1", "gone"]], "its Task is not among the open ones: it is there all the same");
  assert.equal(flow.steps.find(step => step.name === "做")!.count, 1);
  // Two of them at one Task: who made it and who tries it. Neither is left out, and the Task is counted once.
  const two = flowOf([task("a", row("awaiting_acceptance", { delivery: handed() }))], [stop({ id: "s1" }), stop({ id: "s2", memberId: "m2", since: ago(90) })], known, now);
  assert.deepEqual(two.long.map(item => [item.stop?.memberId, item.taskId, item.step, item.since]), [["m2", "a", "试", ago(90)], ["m1", "a", "试", ago(13)]]);
  assert.deepEqual([new Set(two.long.map(item => item.key)).size, two.steps.find(step => step.name === "试")!.count], [2, 1]);
});

test("the five steps: how many stand at each, the longest there, and which is the most held up", () => {
  const flow = flowOf([
    task("a", row("unassigned", { taskState: "todo", assignment: null, since: ago(9000) })), task("b", row("awaiting_assignment", { taskState: "todo", since: ago(6) })),
    task("c", row("running", { since: ago(20) })), task("d", row("rework", { since: ago(126), sentBack: true, delivery: sentBack })),
    task("e", row("awaiting_acceptance", { since: ago(167), delivery: handed() })), task("f", row("awaiting_close", { since: ago(8), delivery: passed })),
    task("g", row("awaiting_live_use", { since: ago(4000), delivery: passed })),
  ], [], known, now);
  assert.deepEqual(flow.steps.map(step => [step.name, step.count, step.since, step.unasked, step.worst]), [
    ["写清", 2, ago(6), 1, false], ["做", 2, ago(126), 0, false], ["试", 1, ago(167), 0, true], ["上线", 1, ago(8), 0, false]]);
  assert.deepEqual([flow.back, flow.toUse, flow.rest.map(item => item.taskId)], [1, 1, ["g"]]);
  assert.deepEqual([flow.long.map(item => item.taskId), flow.fine.map(item => item.taskId)], [["e", "d"], ["c", "f", "b", "a"]], "the longest first; what nobody was asked for after the rest");
  assert.equal(flowOf([task("c", row("running", { since: ago(900) }))], [], known, now).steps.some(step => step.worst), false, "nothing is too long: nothing is red");
  assert.equal(flowOf([task("c", row("running"))], [], { ...known, map: new Map([place("c", { place: "waiting_you", forYou: true, since: ago(500) })]) }, now).steps.some(step => step.worst), false, "what waits for the person is no fault of the step");
});

test("what nobody has is still to be given to somebody, begun or not; but not while somebody is at it, stands still in it, or it was sent back", () => {
  const free = { assignment: null, sessionLine: null }, step = (flow: ReturnType<typeof flowOf>, name: string) => { const at = flow.steps.find(each => each.name === name)!; return [at.count, at.unasked]; };
  const flow = flowOf([task("a", row("unassigned", { taskState: "todo", ...free, since: ago(9000) })), task("b", row("ready", { ...free, since: ago(7) })), task("c", row("ready", { ...free, since: ago(40) })), task("d", row("ready", { ...free, since: ago(9) })),
    task("e", row("ready", { ...free, since: ago(8) })), task("f", row("ready", { sentBack: true, delivery: sentBack, ...free, since: ago(6) }))],
  [{ id: "s1", memberId: "m1", since: ago(3), taskId: "d" }], { ...known, map: new Map([place("e", { working: true })]) }, now);
  assert.deepEqual([step(flow, "写清"), step(flow, "做")], [[3, 3], [3, 0]]);
  assert.deepEqual(flow.long.map(item => [item.taskId, item.step]), [["c", "写清"]], "begun, it is to be taken up in the half hour; not begun, it never waits too long");
  assert.deepEqual([flow.steps[0]!.since, flow.steps[0]!.worst], [ago(40), true]);
  assert.deepEqual(flow.fine.map(item => [item.taskId, waitWords(item, null, () => undefined, false)]), [["e", "正在做"], ["b", "还没派人"], ["f", "返工"], ["d", "停住了"], ["a", "还没派人"]], "what nobody was ever asked for comes last");
  assert.equal(flow.back, 1);
  // It is given to somebody outside, who is not named: they have it.
  assert.deepEqual([standsAt(row("ready", { assignment: { state: "accepted", targetKind: "external", targetId: "x", recipientActorId: null } }))].map(at => [at.step, at.waits, at.by]), [["做", "turn", null]]);
});

test("the line of 成员 goes by the two lists: what stands in one is named, with its count, and nothing is said to be in time that is not known", () => {
  const read = { unread: false, missing: false, more: false }, line = (flow: Parameters<typeof heldUp>[0], more: Partial<typeof read> = {}) => { const held = heldUp(flow, { ...read, ...more }); return held && [held.red, held.alone ?? held.parts.map(({ name, count }) => count ? `${name} ${count}` : name).join(" ")]; };
  const of = (tasks: Parameters<typeof flowOf>[0], stops: Stopped[] = []) => flowOf(tasks, stops, known, now), late = task("a", row("ready", { assignment: null, sessionLine: null, since: ago(90) })), fine = [task("b", row("running")), task("c", row("running"))];
  assert.deepEqual(line(of([late, ...fine])), [true, "耽搁了 1 件 没耽搁 2 件"]);
  assert.deepEqual(line(of(fine)), [false, "没耽搁 2 件"]); assert.deepEqual(line(of([late])), [true, "耽搁了 1 件"]); assert.equal(line(of([])), null);
  // Who stands still at no Task has a line in 协作 and is no Task: the list is named, red, and has no count.
  const idle: Stopped = { id: "s1", memberId: "m1", since: ago(20), taskId: null };
  assert.deepEqual(line(of(fine, [idle])), [true, "耽搁了 没耽搁 2 件"]); assert.deepEqual(line(of([], [idle])), [true, "耽搁了"]);
  assert.deepEqual(line(of([late, ...fine]), { more: true }), [true, "耽搁了 至少 1 件 没耽搁 至少 2 件"]);
  // Who took it up is not all read: some may stand in the wrong list, so that neither count is the least there is, and nothing is red.
  assert.deepEqual(line(of([late, ...fine]), { missing: true, more: true }), [false, "耽搁了 1 件 没耽搁 2 件"]);
  assert.deepEqual(line(of([]), { missing: true }), [false, "有没有耽搁没读全"]);
  assert.deepEqual(line(of([]), { unread: true, missing: true }), [false, "有没有耽搁没读到"]);
});

test("the first four steps come to as many as there are Tasks in the lists below them", () => {
  const free = { assignment: null, sessionLine: null }, stop = (id: string, taskId: string | null, since: string | null = ago(20)): Stopped => ({ id, memberId: id, since, taskId });
  const flow = flowOf([
    task("todo", row("unassigned", { taskState: "todo", ...free, since: ago(9000) })), task("begun", row("ready", { ...free, since: ago(50) })), task("back", row("ready", { ...free, sentBack: true, delivery: sentBack, since: ago(5) })),
    task("again", row("rework", { sentBack: true, delivery: sentBack, since: ago(90) })), task("broke", row("rework", { latestRun: { runId: "x", state: "failed" } })), task("still", row("running")), task("just", row("running")),
    task("on", row("blocked", { dependencies: [{ taskId: "t9", title: "测试库", state: "in_progress", acceptanceSatisfied: false }] })), task("free-on", row("blocked", { ...free, dependencies: [{ taskId: "t9", title: "测试库", state: "in_progress", acceptanceSatisfied: false }] })),
    task("try", row("awaiting_acceptance", { delivery: handed() })), task("out", row("awaiting_release", { delivery: passed })), task("mine", row("running")), task("use", row("awaiting_live_use", { delivery: passed })),
  ], [stop("s1", "still"), stop("s2", "just", ago(2)), stop("s3", "still", ago(15)), stop("s4", null), stop("s5", "gone")], { ...known, map: new Map([place("mine", { place: "waiting_you", forYou: true, since: ago(5) })]) }, now);
  assert.equal(flow.steps.reduce((all, step) => all + step.count, 0), 12);
  assert.equal(tasksIn([...flow.long, ...flow.fine]), 12, "who stands still at no Task, or as the second one at the same, has a line and is no Task more");
  assert.deepEqual([flow.long.length + flow.fine.length, flow.rest.map(item => item.taskId)], [15, ["use"]]);
  assert.deepEqual(flow.steps.map(step => [step.name, step.count, step.unasked]), [["写清", 3, 2], ["做", 7, 0], ["试", 1, 0], ["上线", 1, 0]]);
});

test("standing still is not at once too long; and what the lead said they look at again at some time is not, before that time", () => {
  const stop = (minutes: number | null, more: object = {}): Stopped => ({ id: "s1", memberId: "m1", since: minutes === null ? null : ago(minutes), taskId: "a", ...more });
  const long = (stops: Stopped[], again?: Known["again"], item = row("running", { since: ago(300) }), more: Partial<Known> = {}) => flowOf([task("a", item)], stops, { ...known, ...more, ...again && { again } }, now).long.length;
  assert.deepEqual([long([stop(9)]), long([stop(10)]), long([stop(null)]), long([stop(9, { taskId: null })]), long([stop(11, { taskId: null })])], [0, 1, 1, 0, 1]);
  assert.equal(long([stop(null, { reading: true })]), 0, "since when it stands is being read: it is not put there only to be taken away");
  const asked: Array<[string, string | null]> = [], says = (minutes: number): Known["again"] => (id, since) => { asked.push([id, since]); return { at: ago(minutes), by: "role-lead" }; };
  assert.deepEqual([long([stop(20)], says(-5)), long([stop(20)], says(0)), long([stop(20)], says(5))], [0, 1, 1], "to be looked at again in five minutes, now, five minutes ago");
  assert.deepEqual(asked[0], ["a", ago(20)], "written since it stands, not since the Task lies there");
  const trying = row("awaiting_acceptance", { since: ago(60), delivery: handed() });
  assert.deepEqual([long([], says(-5), trying), long([], () => "reading", trying), long([], () => null, trying)], [0, 0, 1], "not read yet it is not put on one side to jump to the other");
  assert.deepEqual(flowOf([task("a", trying)], [], { ...known, again: says(-5) }, now).fine.map(item => item.again), [{ at: ago(-5), by: "role-lead" }]);
  assert.equal(long([], says(-5), trying, { map: new Map([place("a", { place: "waiting_you", forYou: true, since: ago(60) })]) }), 1, "what waits for the person is theirs, whatever the lead looks at");
});

test("who is at it, by the Turns of the day: made by who has it, tried by somebody else than who made it", () => {
  const seat = (id: string, sessionIds: string[], state = "working") => ({ id, name: id, roleId: `role-${id}`, chat: null, sessionId: sessionIds.at(-1)!, sessionIds, state }) as unknown as TeamMember;
  const team = [seat("dev", ["s-old", "s-dev"]), seat("try", ["s-try"]), { ...seat("lead", ["s-lead"]), lead: true as const }, seat("idle", ["s-idle"], "idle"), seat("new", ["s-new"], null as unknown as string)];
  const turn = (taskId: string, sessionId: string, more: object = {}) => ({ id: taskId, sessionId, taskId, title: null, from: ago(5), to: null, last: ago(5), ...more });
  const byTry = { responsible: { kind: "consumer", id: "role-try", label: "" } };
  const tries = (sessionId: string, more: object = {}, item = row("awaiting_acceptance", { delivery: handed(), ...byTry })) => atNow([task("a", item)], [turn("a", sessionId, more)], team).tried.has("a");
  assert.deepEqual([tries("s-try"), tries("s-try", { to: ago(1) }), tries("s-try", { waits: true }), tries("s-idle")], [true, false, false, false]);
  assert.deepEqual([tries("s-dev"), tries("s-old")], [false, false], "its own Turn still ends, also in the Session it had before");
  assert.equal(tries("s-try", { from: ago(2880), last: ago(2880) }), true, "begun before the day, and still going on");
  // Handed over with no Session named: only its role is told, and one outside the team may be the one who made it.
  const role = row("awaiting_acceptance", { assignment: null, delivery: handed(), ...byTry });
  assert.deepEqual([tries("s-dev", {}, role), tries("s-own", {}, role), tries("s-try", {}, role)], [false, false, true]);
  // The others speak about it too, the lead first of all: that is not trying it.
  assert.deepEqual([tries("s-lead"), tries("s-own")], [false, false]);
  // Who is to try it is written as an identity, which the team does not list: neither the lead nor who made it, and anyone else may be the one.
  const named = row("awaiting_acceptance", { delivery: handed({ consumer: "agent-tester" }), responsible: { kind: "consumer", id: "agent-tester", label: "" } });
  assert.deepEqual(["s-lead", "s-dev", "s-try", "s-own"].map(id => tries(id, {}, named)), [false, false, true, true]);
  // Nobody was written down: the service has the role that made it there, which is not trying its own.
  const nobody = row("awaiting_acceptance", { delivery: handed({ consumer: null }) });
  assert.deepEqual(["s-lead", "s-dev", "s-old", "s-try"].map(id => tries(id, {}, nobody)), [false, false, false, true]);
  const two = [...team, { ...seat("dev2", ["s-dev2"]), roleId: "role-dev" }];
  assert.equal(atNow([task("a", nobody)], [turn("a", "s-try")], two).tried.has("a"), true, "with another seat of that role as well");
  const makes = (sessionId: string, item = row("rework", { sentBack: true, delivery: sentBack })) => atNow([task("a", item)], [turn("a", sessionId)], team).made.has("a");
  assert.deepEqual([makes("s-dev"), makes("s-try"), makes("s-dev", row("rework", { assignment: null, responsible: { kind: "role", id: "role-dev", label: "" } }))], [true, false, true]);
  const { away } = atNow([], [], team);
  assert.deepEqual(["s-dev", "s-idle", "s-new", "s-own", LEAD].map(away), [false, true, false, false, false], "not read what it is at: not said to rest");
  // At another Task by now, listed or not, whatever the map said when this one last changed; a Turn only asked for, one that ended, or one about nobody knows what does not tell that.
  const sent = task("a", row("rework", { since: ago(60), sentBack: true, delivery: sentBack })), working = new Map([place("a", { working: true })]);
  const going = (...turns: ReturnType<typeof turn>[]) => flowOf([sent], [], { ...known, map: working, ...atNow([sent], turns, team) }, now).fine.length === 1;
  assert.deepEqual([going(), going(turn("b", "s-dev")), going(turn("b", "s-dev", { waits: true })), going(turn("b", "s-dev", { to: ago(1) })), going(turn("b", "s-dev", { taskId: null })), going(turn("b", "s-try")), going(turn("b", "s-dev"), turn("a", "s-dev"))],
    [true, false, true, true, true, true, true]);
  // The map is kept up to date all the time, the day only while it is looked at: one kept from before may be the older of the two.
  const before = atNow([sent], [turn("b", "s-dev")], team, false);
  assert.deepEqual([flowOf([sent], [], { ...known, map: working, ...before }, now).fine.length, before.away("s-idle")], [1, true], "that it rests is of the team, not of the day");
});

test("who changed the Session they are talked to in is known by the one before, too, where the day still tells whose it was", () => {
  const seat = (id: string, sessionIds: string[]) => ({ id, name: id, roleId: `role-${id}`, chat: null, sessionId: sessionIds.at(-1)!, sessionIds, state: "working" }) as unknown as TeamMember;
  const team = [seat("dev", ["s-new"]), seat("try", ["s-try"])], known = withPast(team, { "s-dev": "dev", "s-try": "dev", "s-gone": null });
  assert.deepEqual(known.map(member => member.sessionIds), [["s-new", "s-dev"], ["s-try"]], "where the team lists it, that counts");
  assert.deepEqual(withPast(team, undefined), team, "the day was not read");
  // It handed the Task over from the Session before, and speaks of it in this one: that is not trying it.
  const handedOver = row("awaiting_acceptance", { delivery: handed({ consumer: "agent-tester" }), responsible: { kind: "consumer", id: "agent-tester", label: "" } });
  const tried = (members: readonly TeamMember[]) => atNow([task("a", handedOver)], [{ id: "x", sessionId: "s-new", taskId: "a", title: null, from: ago(5), to: null, last: ago(5) }], members).tried.has("a");
  assert.deepEqual([tried(team), tried(known)], [true, false]);
});

test("who is to try it was written down, and the service names whose Task it is instead: the name the goal map has is not theirs", () => {
  const at = (more: object) => { const { waits, by, misnamed } = standsAt(row("awaiting_acceptance", { delivery: handed(), ...more })); return [waits, by, misnamed]; };
  assert.deepEqual(at({ responsible: { kind: "role", id: "role-dev", label: "" } }), ["try", "role-try", true]);
  assert.deepEqual(at({ responsible: { kind: "session", id: "s-dev", label: "" } }), ["try", "role-try", true]);
  assert.deepEqual(at({ responsible: { kind: "consumer", id: "role-try", label: "" } }), ["try", "role-try", undefined]);
  assert.deepEqual(at({ delivery: handed({ consumer: null }) }), ["try", null, undefined], "nobody was");
  assert.deepEqual(at({ delivery: handed({ taskRevisionId: "r0" }), responsible: { kind: "consumer", id: "role-try", label: "" } }), ["try", "role-try", true], "handed over before the Task was written anew: the map has it with whose Task it is");
  // What the lead wrote on it says whom it waits for besides: that is not who tries it.
  for (const next of [{ kind: "leader", id: "agent-lead" }, { kind: "user", id: "小林" }, { kind: "unknown", id: null }]) {
    assert.deepEqual(at({ responsible: { ...next, label: "" } }), ["try", "role-try", true], next.kind); assert.deepEqual(at({ delivery: handed({ consumer: null }), responsible: { ...next, label: "" } }), ["try", null, undefined], next.kind);
  }
  // Also while the Turn it was made in still ends.
  const ending = row("running", { delivery: handed(), before: tried }); ending.timing.rounds[0]!.intervals[0]!.waitingFor = { kind: "leader", id: "agent-lead" };
  assert.deepEqual([standsAt(ending).waits, standsAt(ending).by], ["try", "role-try"]);
  // A step of a Flow names its own.
  const step = { checkId: "看", required: true, verdict: false, state: "waiting", actorId: "role-look", sessionId: null, observationId: null };
  assert.deepEqual([{ kind: "consumer", id: "role-look" }, { kind: "user", id: "小林" }, { kind: "unknown", id: null }].map(next => at({ flowSteps: [step], responsible: { ...next, label: "" } })), [["try", "role-look", undefined], ["try", "小林", undefined], ["try", null, undefined]]);
});

test("who has it stands still, at another Task: that is said of it as 今天 says it, and it counts as it did", () => {
  const since = { since: ago(60), sentBack: true, delivery: sentBack }, back = row("rework", since), stands = (id: string, called?: string) => ["s-dev", "role-dev"].includes(id) && (called === undefined || called === "开发"), elsewhere: Stopped = { id: "x", memberId: "seat-dev", since: ago(20), cause: "连不上模型", taskId: "b" };
  const seen = (item: LeaderWorkTask, more: Partial<Known> = {}) => { const { steps, long, fine, back } = flowOf([task("a", item), task("b", row("running"))], [elsewhere], { ...known, stands, ...more }, now), one = [...long, ...fine].find(each => each.key === "a")!;
    return { words: waitWords(one, it, () => "测试库", long.includes(one)), counts: [steps.map(step => step.count), long.length, fine.length, back], one }; };
  const says = (item: LeaderWorkTask, more: Partial<Known> = {}) => seen(item, more).words, map = (more: Partial<GoalMapTask>) => ({ map: new Map([place("a", more)]) });
  assert.equal(says(back), "停住了"); assert.equal(says(back, { stands: undefined }), "返工"); assert.equal(says(back, { stands: () => false }), "返工");
  const { one, counts } = seen(back); assert.deepEqual([one.stop, one.since, one.back, one.waits], [undefined, ago(60), true, "again"], "why it stands still is said where it does"); assert.deepEqual(counts, seen(back, { stands: undefined }).counts);
  assert.deepEqual([row("running"), row("unknown"), row("awaiting_delivery"), row("running", since), row("blocked", { pendingImpactCount: 1 })].map(item => says(item)), Array(5).fill("停住了"));
  assert.equal(seen(row("running", since), map({ working: true })).one.going, false, "the map was read before it stopped");
  // The person's own, what waits for somebody else or another Task, and what nobody makes say what they did.
  assert.deepEqual([says(back, { carded: new Map([["a", ago(5)]]) }), says(row("rework", since), map({ place: "waiting_other", waitingOn: "小林" })), says(row("blocked", { dependencies: [{ taskId: "t9", title: "测试库", state: "todo", acceptanceSatisfied: false }] })), says(row("rework", { latestRun: { runId: "x", state: "failed" } })),
    says(row("awaiting_acceptance", { delivery: handed() }), { stands: () => true }), says(row("awaiting_close", { delivery: passed }), { stands: () => true }), says(row("awaiting_assignment", { taskState: "todo", assignment: { state: "assigned", targetKind: "owned", targetId: "s-dev", recipientActorId: null } }))],
    ["等你定", "等它回答", "等“测试库”", "没做成，等重做", "等独立体验试", "试过了，等关掉", "等它接"]);
  // Asked of the very one that stands still, there is nobody else to wait for.
  assert.equal(says(back, map({ place: "waiting_other", waitingOn: "开发" })), "停住了");
  // Where the map gives the identity, that is looked at: a person who is called as the one that stands still is, is somebody else.
  const known_as = (id: string, called?: string, identity?: string | null) => stands(id, identity ? undefined : called) && (!identity || identity === "actor-dev");
  const of = (waitingActorId: string) => says(back, { stands: known_as, ...map({ place: "waiting_other", waitingOn: "开发", waitingActorId }) });
  assert.deepEqual([of("actor-dev"), of("actor-person")], ["停住了", "等它回答"]);
  // With no team file nobody has an identity written: the one who stands still is known by its name, and is still said to.
  const dev = { id: "seat-dev", name: "开发", roleId: "role-dev", sessionIds: ["s-dev"] } as unknown as TeamMember;
  const bare: Among = { actorId: "me", members: [dev], lead: undefined, signs: new Map(), onFile: { identities: new Map(), members: new Set() }, nameOf: () => null, calledSo: () => null, owned: null };
  const unfiled = (id: string, called?: string, identity?: string | null) => stands(id) && meansOneOf(bare, [dev], called, identity, () => undefined);
  assert.equal(says(back, { stands: unfiled, ...map({ place: "waiting_other", waitingOn: "开发", waitingActorId: "actor-dev" }) }), "停住了");
  // It is waited for since it was asked, and too long as it was before.
  const own = map({ place: "waiting_other", waitingOn: "开发", since: ago(40) }), [still, before] = [seen(back, own), seen(back, { ...own, stands: undefined })];
  assert.deepEqual([still, before].map(({ one }) => [one.since, one.waits, one.halted]), [[ago(40), "answer", true], [ago(40), "answer", undefined]]); assert.deepEqual(still.counts, before.counts); assert.deepEqual([still.one.by, still.one.from], [still.one.from, before.one.from]);
  // Another of its Sessions is at it by the Turns of the day.
  assert.equal(says(back, { made: new Set(["a"]) }), "返工");
});

test("a line says what is waited for, in words", () => {
  const words = (item: LeaderWorkTask, more: Partial<Known> = {}, stops: Stopped[] = []) => { const flow = flowOf([task("a", item)], stops, { ...known, ...more }, now); return waitWords([...flow.long, ...flow.fine, ...flow.rest][0]!, it, id => id === "t9" ? "测试库" : undefined, flow.long.length > 0); };
  const on = (state: string, title: string | null = "测试库") => row("blocked", { dependencies: [{ taskId: "t9", title, state, acceptanceSatisfied: false }] });
  assert.deepEqual([on("todo"), on("cancelled"), on("done")].map(item => words(item)), ["等“测试库”", "“测试库”取消了", "“测试库”关了，没办成"]);
  assert.equal(words(row("awaiting_prerequisite", { waitingTask: { taskId: "t9", state: "todo" } })), "等“测试库”");
  assert.equal(words(row("awaiting_prerequisite", { waitingTask: { taskId: "t7", state: "todo" } })), "等另一件任务", "an identifier is not written");
  assert.deepEqual([row("awaiting_release"), row("awaiting_close")].map(item => words(item)), ["试过了，等上线", "试过了，等关掉"]);
  assert.deepEqual([words(row("awaiting_acceptance", { delivery: handed() })), words(row("awaiting_acceptance", { delivery: handed() }), { tried: new Set(["a"]) }), words(row("awaiting_acceptance", { delivery: handed() }), { map: new Map([place("a", { place: "waiting_you", forYou: true })]) }), words(row("awaiting_acceptance", { delivery: handed() }), { carded: new Map([["a", ago(5)]]) })], ["等独立体验试", "正在试", "等你试", "等你定"]);
  assert.equal(words(row("awaiting_delivery")), "跑完没交");
  const asked = row("awaiting_assignment", { taskState: "todo", assignment: { state: "assigned", targetKind: "owned", targetId: "s-dev", recipientActorId: null } });
  assert.deepEqual([words(asked), words(asked, { made: new Set(["a"]) })], ["等它接", "正在看"], "asked whether they take it, they read it: it is not being made yet");
  const first = row("awaiting_acceptance", { delivery: handed(), responsible: { kind: "unknown", id: null, label: "" } }); first.timing.current.waitingFor = { kind: "leader", id: null };
  assert.equal(words(first, { map: new Map([place("a", { place: "waiting_you", forYou: true })]) }), "等你试", "theirs to try: there is nothing to decide");
  const before = (acceptancePrecondition: string) => words(row("awaiting_acceptance", { delivery: handed(), acceptanceConvention: { acceptancePrecondition, readiness: "waiting_precondition" } }));
  assert.deepEqual(["release", "migration", "config_restart", "refresh"].map(before), ["等发布", "等迁移", "等改配置并重启", "等刷新"]);
  assert.deepEqual([words(row("rework", { sentBack: true, delivery: sentBack })), words(row("rework", { latestRun: { runId: "x", state: "failed" } }))], ["返工", "没做成，等重做"]);
  // Whoever is to make it again may stand still meanwhile: that is said of them, not of the work. What was not sent back says it itself.
  const stands = (item: LeaderWorkTask) => words(item, {}, [{ id: "x", memberId: "dev", since: ago(20), cause: "连不上模型", taskId: "a" }]);
  assert.deepEqual([stands(row("rework", { sentBack: true, delivery: sentBack })), stands(row("running", { sentBack: true, delivery: sentBack })), words(row("running", { sentBack: true, delivery: sentBack })), stands(row("running"))], ["返工", "返工", "返工", "停住了：连不上模型"]);
  // Until it is handed over anew it is so whatever became of it since: given out again, taken, lined up, taken back, run and not handed over. What it waits for besides that comes first, as on the goal map.
  const since = { sentBack: true, delivery: sentBack }, taken = (state: string) => ({ ...since, assignment: { state, targetKind: "owned", targetId: "s-dev", recipientActorId: null } });
  assert.deepEqual([row("awaiting_assignment", taken("assigned")), row("ready", taken("accepted")), row("ready", { ...taken("accepted"), sessionLine: { sessionId: "s-dev", position: 3, state: "queued" } }), row("unassigned", { ...since, assignment: null }), row("awaiting_delivery", since)].map(item => [words(item), stands(item)]), Array(5).fill(["返工", "返工"]));
  assert.deepEqual([words(row("blocked", { ...since, pendingImpactCount: 1 })), words(row("rework", since), { carded: new Map([["a", ago(5)]]) })], ["等依据复核", "等你定"]);
  // Whether it is being made just now nobody can say, or a person was given it by hand: that is not said to be left lying. So too where who has it stands still.
  const held = (waits: Item["waits"], more: Partial<Item> = {}) => waitWords({ key: "k", taskId: "a", title: "活", step: "做", since: null, by: null, from: null, back: true, yours: false, going: false, over: false, waits, ...more } as Item, { name: "小周", it: "它" }, () => undefined, false), stop = { stop: { id: "x", memberId: "dev", since: null, cause: "连不上模型" } } as Partial<Item>;
  assert.deepEqual([held("unsure"), held("unsure", stop), held("take", { person: true }), held("turn", { person: true }), held("again", { person: true }), held("answer"), held("check"), held("again", { ...stop, task: { id: "b", title: "另一件", over: null } as never }), held("again", stop)],
    ["说不准做没做完", "说不准做没做完", "等它接", "在它手上", "返工", "等它回答", "等它核对", "等“另一件”", "返工"]);
  // Somebody at it, whoever and as what: it is being made again, and that is what is said.
  assert.deepEqual([held("unsure", { going: true }), held("take", { person: true, going: true }), held("turn", { person: true, going: true }), held("held", { going: true, byTurns: true }), held("check", { going: true })], ["返工", "返工", "返工", "返工", "返工"]);
  assert.deepEqual([row("blocked", { pendingImpactCount: 1 }), row("blocked", { queueHold: "budget_exhausted" }), row("blocked", { queueHold: "occupied" })].map(item => words(item)), ["等依据复核", "额度用完了", "停在队里"]);
  assert.equal(words(row("ready", { taskState: "todo", sessionLine: { sessionId: "s-dev", position: 3, state: "queued" } })), "排在第 3 个");
  // In a line before it is assigned: the service still has it as given to nobody, or as given out before it was written anew.
  for (const taskState of ["todo", "in_progress"]) for (const assignment of [null, { ...had, targetId: "s-else", taskRevisionId: "r0" }]) {
    const lined = row("unassigned", { taskState, assignment, sessionLine: { sessionId: "s-dev", position: 2, state: "queued" } });
    assert.deepEqual([words(lined), standsAt(lined).by, rowOf(lined, null, false).unasked], ["排在第 2 个", "s-dev", false]);
    // Held there it does not begin by itself: it is for the lead, as long as nobody has it.
    const held = row("unassigned", { taskState, assignment, sessionLine: { sessionId: "s-dev", state: "suspended" } });
    assert.deepEqual([words(held), rowOf(held, null, false).unasked], ["还没派人", true]);
  }
  assert.deepEqual([20_000, 45 * minute, 167 * minute, 120 * minute, 50 * 60 * minute].map(waitedFor), ["不到 1 分钟", "45 分钟", "2 小时 47 分", "2 小时", "2 天"]);
});

test("a line does not say of real use that its day is over before it is, and counts the person's own from that day", () => {
  const use = (dueAt: string, more: Partial<Known> = {}) => { const flow = flowOf([task("a", row("awaiting_live_use", { since: ago(9000), delivery: passed, liveUse: { by: "me", dueAt, where: "订单页" } }))], [], { ...known, ...more }, now), item = [...flow.long, ...flow.fine, ...flow.rest][0]!;
    return [waitWords(item, it, () => undefined, flow.long.length > 0), item.since]; };
  assert.deepEqual(use(ago(-600)), ["还没到说好的那天", ago(-600)]);
  assert.deepEqual(use(ago(1500)), ["过了说好的那天", ago(1500)]);
  assert.deepEqual(use(ago(40), { map: new Map([place("a", { place: "handed_over", forYou: true, since: ago(9000) })]) }), ["等你去用", ago(40)], "not since it was handed over");
});

test("work a person took, or gave in for whoever gave it out to look at, waits for no answer and for nobody to be asked", () => {
  const personal = (state: string, more: object = {}) => ({ assignment: null, personalHandoff: { state, recipientActorId: "小林", version: 1, taskRevisionId: "r1", ...more } });
  const one = (item: LeaderWorkTask, waitingOn: string) => { const flow = flowOf([task("a", item)], [], { ...known, map: new Map([place("a", { place: "waiting_other", waitingOn, since: ago(90) })]) }, now), it = [...flow.long, ...flow.fine, ...flow.rest][0]!; return [it.waits, it.by, flow.long.length]; };
  assert.deepEqual(one(row("ready", { since: ago(90), ...personal("accepted") }), "小林"), ["turn", "小林", 0]);
  assert.deepEqual(one(row("ready", { since: ago(90), responsible: { kind: "user", id: "小周", label: "" }, ...personal("submitted", { reviewBy: "小周" }) }), "小周"), ["check", "小周", 1]);
  assert.equal(waitWords({ ...flowOf([task("a", row("running"))], [], known, now).fine[0]!, waits: "check", going: false }, null, () => undefined, true), "等对方核对");
});

test("a Session of the person's own has it, though it was given to nobody: it is at work, not unasked", () => {
  const mine = flowOf([task("a", row("unassigned", { taskState: "todo", assignment: null, since: ago(300) }))], [], { ...known, map: new Map([place("a", { working: true })]) }, now);
  assert.deepEqual([mine.steps[0]!.unasked, mine.long.length, mine.fine.map(item => [item.by, waitWords(item, it, () => undefined, false)])], [0, 0, [[null, "正在做"]]]);
  // At work is who makes it: that says nothing of who is to close it.
  assert.equal(flowOf([task("a", row("awaiting_close", { since: ago(300), delivery: passed }))], [], { ...known, map: new Map([place("a", { working: true })]) }, now).long.length, 1);
});

test("a Task a Session of one's own took without being given it is not said to stand with whoever's it is, and nobody is named for it", () => {
  const back = standsAt(row("rework", { sentBack: true, delivery: sentBack, assignment: null, responsible: { kind: "role", id: "role-dev", label: "" } }));
  assert.equal(back.unheld, true);
  assert.equal(standsAt(row("running")).unheld, undefined, "given to somebody");
  const place = (working: boolean) => new Map([["a", { id: "a", place: "rework", working, owner: "role-dev" } as GoalMapTask]]);
  const seen = (working: boolean) => { const flow = flowOf([{ id: "a", title: "甲", at: back }], [], { ...known, map: place(working), stands: id => id === "role-dev" }, now); const item = [...flow.long, ...flow.fine, ...flow.rest][0]!; return [!!item.halted, item.by]; };
  assert.deepEqual(seen(false), [true, "role-dev"], "nobody is at it, and whose it is stands still");
  assert.deepEqual(seen(true), [false, null], "at work, and nobody given it: a Session of a person's own has it");
  // At work by the Turns of the day, and not by the goal map: of who has it by its role, or of who tries it. That is no Session of one's own.
  const line = (at: ReturnType<typeof standsAt>, more: Partial<Known>) => { const flow = flowOf([{ id: "a", title: "甲", at }], [], { ...known, map: place(false), ...more }, now); const item = [...flow.long, ...flow.fine, ...flow.rest][0]!; return [item.going, item.by]; };
  assert.deepEqual(line(back, { made: new Set(["a"]) }), [true, "role-dev"], "who has it by their role is making it again");
  const tried = standsAt(row("awaiting_acceptance", { delivery: handed(), assignment: null, responsible: { kind: "consumer", id: "role-try", label: "" } }));
  assert.deepEqual(line(tried, { tried: new Set(["a"]) }), [true, "role-try"], "who tries it stays named, though nobody is given it");
});
