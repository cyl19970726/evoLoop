import assert from "node:assert/strict";
import test from "node:test";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import { numbersOf } from "../src/renderer/pages/goals/layout";
import { askedOf, settledTasks, tasksUnread, todayCount, waitingTasks } from "../src/renderer/pages/today/order";
import type { GoalMap } from "../src/shared/goal-map";
import { goalMap } from "./fixture/goal-map";

const map = goalMap(300);
const mine = map.tasks.filter(task => task.place === "waiting_you");
/** Handed over, and the day agreed for real use has come: they wait for the person as well. */
const due = map.tasks.filter(task => task.forYou && task.place !== "waiting_you");
const at = (minute: number) => new Date(Date.UTC(2026, 0, 15, 4, minute)).toISOString();
const request = (id: string, taskId: string | null) => ({ kind: "decision_request", id, title: id, detail: "", at: at(0), options: [], taskId });
const decided = (items: object[], more: object = {}) => ({ observedAt: at(0), items, ...more }) as unknown as DecisionsForMe;
const fresh = { decisions: false, map: false };

test("a Task with a decision or a question listed is not listed a second time; a question a Turn asks names no Task", () => {
  const [a, b, c] = mine;
  const decisions = decided([request("d", a!.id), { kind: "task_question", id: "q", title: "问", detail: "", at: at(0), taskId: b!.id }],
    { sessionQuestions: [{ id: "turn", sessionId: c!.sessionId ?? "s", at: at(0), questions: [{ id: "q", question: "哪里" }] }] });
  const listed = waitingTasks(map, decisions).map(task => task.id);
  assert.equal(listed.length, mine.length + due.length - 2);
  assert.ok(!listed.includes(a!.id) && !listed.includes(b!.id) && listed.includes(c!.id));
  assert.ok(waitingTasks(map, decisions).every(task => task.place === "waiting_you" || task.forYou), "the service's word, none judged here");
});

test("a Task I agreed to use waits for me once the service says its day has come, and not before", () => {
  const handed = map.tasks.find(task => task.place === "handed_over")!;
  const due = { ...handed, id: "due", forYou: true }, early = { ...handed, id: "early", forYou: false };
  assert.deepEqual(waitingTasks({ tasks: [due, early] }, null).map(task => task.id), ["due"]);
});

test("the longest wait comes first, and one with no time last", () => {
  const since = waitingTasks(map, null).map(task => task.since ?? "9999");
  assert.deepEqual(since, [...since].sort());
});

test("the number beside 今天 is 目标与任务's 等你, plus only the decisions with no Task and the stops to end", () => {
  const onTasks = [request("one", mine[0]!.id), request("two", mine[1]!.id)];
  const loose = [request("loose", null), { kind: "stage_proposal", id: "stage", title: "s", detail: "", at: at(0) }];
  const decisions = decided([...onTasks, ...loose], { sessionQuestions: [{ id: "turn", sessionId: "s", at: at(0), questions: [{ id: "q", question: "哪里" }] }] });
  const goals = numbersOf(map.tasks).at.waiting_you, stops = 2;
  assert.ok(goals > 2 && due.length > 0);
  assert.equal(todayCount(decisions, waitingTasks(map, decisions), { data: map }, fresh, stops)! - goals - due.length, loose.length + 1 + stops);
});

const reading = <T>(data: T | null, freshness: "current" | "checking" | "saved" | "failed") => ({ data, freshness });
const stands = (place: GoalMap["tasks"][number]["place"]): GoalMap => ({ ...map, tasks: map.tasks.map(task => task.id === mine[0]!.id ? { ...task, place, forYou: place === "waiting_you" } : task) });
const has = (tasks: ReturnType<typeof settledTasks>) => tasks!.some(task => task.id === mine[0]!.id);

test("a question answered does not bring its Task back before a map from after the answer is in", () => {
  const asked = decided([{ kind: "task_question", id: "q", title: "问", detail: "", at: at(0), taskId: mine[0]!.id }]), answered = decided([]);
  const before = settledTasks(undefined, reading(asked, "current"), reading(map, "current"))!.map(task => task.id);
  assert.ok(!before.includes(mine[0]!.id));
  // The decisions are in first; the map still says it waits.
  for (const state of ["checking", "failed", "saved"] as const) assert.ok(!has(settledTasks(before, reading(answered, "current"), reading(map, state))), state);
  assert.ok(!has(settledTasks(before, reading(answered, "current"), reading(stands("doing"), "current"))), "the new map says it is being done");
  assert.ok(has(settledTasks(before, reading(answered, "current"), reading(map, "current"))), "the new map says it still waits, for something else");
});

test("a Task is not listed before the decision about it can have arrived", () => {
  // The first list: neither is taken without the other.
  assert.equal(settledTasks(undefined, reading(null, "checking"), reading(map, "current")), null);
  assert.equal(settledTasks(undefined, reading(decided([]), "current"), reading(null, "checking")), null);
  // Later: a map that is in before the decisions adds nothing, and drops what no longer waits.
  const before = [mine[1]!.id, mine[0]!.id];
  const meanwhile = settledTasks(before, reading(decided([]), "checking"), reading(stands("doing"), "current"))!;
  assert.deepEqual(meanwhile.map(task => task.id), [mine[1]!.id]);
  // Known not to be readable, or offline: what is at hand is listed.
  assert.ok(has(settledTasks(undefined, reading(null, "failed"), reading(map, "current"))));
  assert.ok(has(settledTasks(undefined, reading(decided([]), "saved"), reading(map, "saved"))));
});

test("no number unless all of it was read; a service that has no goal map is counted as before", () => {
  const decisions = decided([request("loose", null)]);
  const count = (read: { data: GoalMap | null; error?: { code: string } }, old = fresh) => todayCount(decisions, waitingTasks(read.data, decisions), read, old, 0);
  assert.equal(count({ data: null }), null, "still being read");
  assert.equal(count({ data: null, error: { code: "INTERNAL" } }), null);
  assert.equal(count({ data: { ...map, truncated: true } }), null);
  assert.equal(count({ data: map }, { decisions: false, map: true }), null);
  assert.equal(todayCount(null, [], { data: map }, fresh, 1), null);
  assert.equal(todayCount(decisions, null, { data: map }, fresh, 1), null, "the first list is not there yet");
  assert.equal(count({ data: null, error: { code: "HTTP_404" } }), 1);
  assert.equal(count({ data: null, error: { code: "FORBIDDEN" } }), 1);
});

test("what could not be read is said", () => {
  const read = (data: GoalMap | null, freshness: string, code?: string) => ({ data, freshness, ...code ? { error: { code } } : {} });
  assert.equal(tasksUnread(read(map, "current"), false), null);
  assert.equal(tasksUnread(read(null, "checking"), false), null);
  assert.match(tasksUnread(read(map, "failed"), true)!, /没读到最新的/);
  assert.match(tasksUnread(read({ ...map, truncated: true }, "current"), false)!, /还有更多/);
  assert.match(tasksUnread(read(null, "failed", "HTTP_404"), true)!, /服务版本旧/);
  assert.match(tasksUnread(read(null, "failed", "FORBIDDEN"), true)!, /没有权限/);
  assert.match(tasksUnread(read(null, "saved"), true)!, /还没读过/);
  assert.match(tasksUnread(read(null, "failed"), true)!, /没读到/);
});

const record = (more: object) => ({ task: {}, revision: { id: "r2" }, proposal: { consumer: "me" }, ...more }) as never;
const delivery = (revision = "r2") => ({ id: "d", taskRevisionId: revision, createdAt: at(1) });
const seen = (result: string, minute: number, observer = "me") => ({ deliveryId: "d", observer, result, createdAt: at(minute) });
const handoff = (state: string, recipientActorId: string, assignedBy: string) => ({ personalHandoff: { state, recipientActorId, assignedBy } });

test("what is asked for is read from the Task's own record, and nothing is said where it does not show", () => {
  assert.equal(askedOf(record({ deliveries: [delivery()] }), "me"), "验收");
  assert.equal(askedOf(record({ deliveries: [delivery()], observations: [seen("used", 2)] }), "me"), "关闭");
  assert.equal(askedOf(record({ deliveries: [delivery()], observations: [seen("used", 2), seen("failed", 3)] }), "me"), "验收");
  assert.equal(askedOf(record({ deliveries: [delivery()], observations: [seen("used", 2, "another")] }), "me"), "验收");
  // A delivery of the Task as it was written before is not what waits.
  assert.equal(askedOf(record({ deliveries: [delivery("r1")] }), "me"), null);
  assert.equal(askedOf(record(handoff("assigned", "me", "boss")), "me"), "接手");
  assert.equal(askedOf(record(handoff("submitted", "worker", "me")), "me"), "核对");
  assert.equal(askedOf(record({}), "me"), null);
});

test("a Task whose day of real use has come asks for it to be used, not to be closed", () => {
  const due = record({ task: { state: "in_progress" }, deliveries: [{ ...delivery(), actorId: "worker" }], observations: [seen("used", 2)],
    completion: { boundary: "used", handedOver: { handedOverAt: at(3) }, liveUse: { plan: { by: "me", dueAt: at(4), where: "订单页" }, records: [] } } });
  // The small row has no room for the place, which would push the Task's name out of it: its page says where.
  assert.equal(askedOf(due, "me", { place: "handed_over", forYou: true }), "去用一次");
  assert.equal(askedOf(due, "me", { place: "waiting_you", forYou: false }), "关闭");
});

test("what the map says it waits for is listened to first, and the record only where it says nothing", () => {
  const on = (forYouTo: "accept" | "use" | null | undefined, forYou = true) => ({ place: "waiting_you" as const, forYou, forYouTo });
  const served = record({ deliveries: [delivery()], observations: [seen("used", 2)] });
  assert.equal(askedOf(served, "me", on("accept")), "验收");
  assert.equal(askedOf(served, "me", on("use")), "去用一次");
  // No place to use it in is written: it is still to be used.
  assert.equal(askedOf(record({}), "me", { place: "handed_over", forYou: true, forYouTo: "use" }), "去用一次");
  // Something else, a service from before, and a Task that does not wait for me: as before.
  assert.equal(askedOf(served, "me", on(null)), "关闭");
  assert.equal(askedOf(served, "me", on(undefined)), "关闭");
  assert.equal(askedOf(served, "me", on("accept", false)), "关闭");
});
