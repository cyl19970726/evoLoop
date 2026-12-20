// The Task page in figures (docs/frontend/pages/tasks.md 中间、右栏): the step bar from the real phase, the completion conditions counted only when
// they are one list, what is recorded about them as a whole, what happened in order, which open Tasks wait on this one, and the milestone as a span of
// days. A missing reading stays missing (said in words, a dashed track), never 0 and never a made-up tick.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import type { ConsumerObservation, Delivery, TaskClosure } from "@evoloop/contracts/workflow";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { completionStandings, conditionCount, dependentsOf, latestDeliveryUse, milestoneSpan, progressEvents, taskStepBar } from "../src/features/workflow/taskPagePresentation.ts";

const delivery = (id: string, createdAt: string, extra: Partial<Delivery> = {}): Delivery => ({ projectId: "p", id, taskId: "t", taskRevisionId: "r", runId: null,
  artifactRef: "doc", artifactRevision: "1", contentHash: "h", technicalResult: "passed", technicalEvidence: "", reason: "", actorId: "agent-dev", createdAt, ...extra });
const use = (id: string, deliveryId: string, result: ConsumerObservation["result"], createdAt: string): ConsumerObservation => ({ projectId: "p", id, taskId: "t", deliveryId,
  observer: "reviewer", observerKind: "human", result, evidence: "", reason: "", actorId: "reviewer", createdAt });

test("the step bar is placed from the phase, a closed task is past all four, and an unread phase lights nothing and says why", () => {
  const base = { state: "in_progress" as const, read: "ready" as const, assignment: "accepted" as const, deliveries: 0, latestUse: null };
  const running = taskStepBar({ ...base, phase: "running" });
  assert.equal(running.current, 1);
  assert.deepEqual(running.notes, ["已接受", "现在", "还没有", "等交付"]);
  assert.equal(running.caption, null);
  const accepting = taskStepBar({ ...base, phase: "awaiting_acceptance", deliveries: 2 });
  assert.equal(accepting.current, 3);
  assert.deepEqual(accepting.notes, ["已接受", undefined, "第 2 份", "现在"]);
  assert.equal(taskStepBar({ ...base, state: "done", phase: null, read: "failed" }).current, 4, "a closed task needs no projection to be past the steps");
  // A closed task waits for nothing: closed by a decision with no delivery, or closed with a delivery and no use record, its steps never say 等交付 or 待验收.
  assert.deepEqual(taskStepBar({ ...base, state: "done", phase: "closed", assignment: "released" }).notes, ["已释放", undefined, "没有交付记录", "已关闭"]);
  assert.deepEqual(taskStepBar({ ...base, state: "done", phase: "closed", deliveries: 1 }).notes, ["已接受", undefined, "第 1 份", "已关闭"]);
  assert.deepEqual(taskStepBar({ ...base, state: "done", phase: "closed", deliveries: 1, latestUse: "used" }).notes.slice(2), ["第 1 份", "已使用"]);
  const unread = taskStepBar({ ...base, phase: null, read: "failed", assignment: "failed" });
  assert.ok(Number.isNaN(unread.current));
  assert.match(unread.caption!, /未读到/);
  assert.equal(unread.notes[0], "未读到");
  assert.match(taskStepBar({ ...base, phase: null }).caption!, /未登记/);
  assert.match(taskStepBar({ ...base, phase: "unknown" }).caption!, /待核对/);
  const cancelled = taskStepBar({ ...base, state: "cancelled", phase: "cancelled" });
  assert.equal(cancelled.hidden, true);
  assert.match(cancelled.caption!, /已取消/);
});

test("conditions are counted only when they are one list", () => {
  assert.equal(conditionCount("1. 选中哪一项\n2. 抽屉\n   继续写的一行\n\n3. 读取失败"), 3);
  assert.equal(conditionCount("- 一\n- 二"), 2);
  assert.equal(conditionCount("先说明一句。\n\n1. 一"), null, "prose before the list: not counted");
  assert.equal(conditionCount("交付并被使用即可。"), null);
  assert.equal(conditionCount(""), null);
});

test("what is recorded about the conditions: the latest delivery's own use, the closure and the boundary; never an older delivery's use", () => {
  const who = (actor: string) => actor, when = (at: string) => at.slice(0, 10);
  const none = completionStandings({ deliveries: [], observations: [], closures: [], boundary: null, who, when });
  assert.deepEqual(none.map(item => item.text), ["还没有交付，也就没有验收记录"]);
  const first = delivery("d1", "2026-11-01T00:00:00Z"), second = delivery("d2", "2026-11-03T00:00:00Z");
  const waiting = completionStandings({ deliveries: [second, first], observations: [use("o1", "d1", "used", "2026-11-02T00:00:00Z")], closures: [], boundary: null, who, when });
  assert.deepEqual(waiting.map(item => item.text), ["第 2 份交付待验收"]);
  assert.deepEqual(latestDeliveryUse([second, first], []).delivery?.id, "d2");
  const closure = { projectId: "p", id: "c", taskId: "t", taskRevisionId: "r", deliveryId: "d2", acceptanceResult: "met", acceptanceEvidence: "", reason: "", actorId: "lead", createdAt: "2026-11-05T00:00:00Z" } as TaskClosure;
  const closed = completionStandings({ deliveries: [first, second], observations: [use("o2", "d2", "used", "2026-11-04T00:00:00Z")], closures: [closure],
    boundary: { value: "未满足：PR #4 还没有合并进主干", tone: "wait" }, who, when });
  assert.deepEqual(closed.map(item => item.key), ["closure", "use", "boundary"]);
  // Closed with a delivery that has no use record: it is not "waiting for acceptance" any more.
  const closedUnused = completionStandings({ deliveries: [first], observations: [], closures: [closure], boundary: null, who, when });
  assert.equal(closedUnused.find(item => item.key === "use")!.text, "第 1 份交付没有使用记录");
  assert.match(closed[1]!.text, /^最新验收：已使用 · reviewer · 2026-11-04$/);
  assert.equal(closed[2]!.tone, "waiting");
});

test("progress lists creation, state changes, each assignment version, deliveries, uses and the closure, oldest first", () => {
  const revisions = [
    { id: "r2", version: 2, state: "in_progress" as const, actorId: "lead", createdAt: "2026-11-02T00:00:00Z" },
    { id: "r1", version: 1, state: "todo" as const, actorId: "lead", createdAt: "2026-11-01T00:00:00Z" },
    { id: "r3", version: 3, state: "in_progress" as const, actorId: "lead", createdAt: "2026-11-02T01:00:00Z" },
  ];
  const assignment = (version: number, state: TaskSessionAssignment["state"], updatedAt: string, ack: TaskSessionAssignment["ack"] = null) => ({
    projectId: "p", taskId: "t", version, taskRevisionId: "r2", target: { kind: "owned", sessionId: "s1" }, recipientActorId: null, state, ack, actorId: "lead", reason: "", updatedAt,
  }) as TaskSessionAssignment;
  const events = progressEvents({
    revisions, assignments: [assignment(1, "assigned", "2026-11-02T02:00:00Z"), assignment(2, "accepted", "2026-11-02T04:00:00Z",
      { method: "direct", actorId: "agent-dev", observerActorId: "agent-dev", evidence: "", sourceRef: null, at: "2026-11-02T03:00:00Z" })],
    deliveries: [delivery("d1", "2026-11-03T00:00:00Z", { submittedByActorId: "agent-dev", technicalResult: "failed" })],
    observations: [use("o1", "d1", "failed", "2026-11-03T01:00:00Z")], closures: [],
    agentKey: item => item.target.kind === "owned" ? `owned:${item.target.sessionId}` : "x",
  });
  assert.deepEqual(events.map(event => event.text), ["新建了任务", "把任务改为“进行中”", "分派给", "接受了这项任务", "交付了第 1 份成果，技术检查未通过", "验收：使用失败"],
    "the edit that kept the state (r3) stays in 历史");
  assert.deepEqual(events[2]!.object, { key: "owned:s1" });
  assert.deepEqual(events[3]!.who, { kind: "agent", key: "owned:s1" });
  assert.equal(events[3]!.at, "2026-11-02T03:00:00Z", "acceptance is placed at its acknowledgement");
  assert.deepEqual(progressEvents({ revisions: null, assignments: null, deliveries: [], observations: [], closures: [], agentKey: () => "" }), [], "unread history adds nothing made up");
});

test("same-millisecond events still sort causally (交付 → 验收 → 关闭), never by the key's kind prefix alphabetically", () => {
  const stamp = "2026-11-05T00:00:00.000Z";
  const closure = { projectId: "p", id: "c1", taskId: "t", taskRevisionId: "r1", deliveryId: "d1", acceptanceResult: "met", acceptanceEvidence: "", reason: "", actorId: "lead", createdAt: stamp } as TaskClosure;
  const events = progressEvents({
    revisions: null, assignments: null, deliveries: [delivery("d1", stamp)], observations: [use("o1", "d1", "used", stamp)], closures: [closure], agentKey: () => "",
  });
  // All three share one timestamp. Alphabetically by key prefix ("closure" < "delivery" < "observation") this used to read 关闭、交付、验收 — a
  // closure ahead of the delivery and observation it closes, which cannot have happened first.
  assert.deepEqual(events.map(event => event.text), ["交付了第 1 份成果", "验收：已使用", "关闭了任务，记录验收已满足"]);
});

test("tasks after this one are the open tasks that list it as a prerequisite, in the index's order", () => {
  const row = (taskId: string, deps: string[]) => ({ taskId, dependencies: deps.map(id => ({ taskId: id })) }) as unknown as LeaderWorkTask;
  assert.deepEqual(dependentsOf("a", [row("c", ["a"]), row("a", ["a"]), row("b", []), row("d", ["x", "a"])]).map(item => item.taskId), ["c", "d"]);
});

test("a milestone is a span from the day it was set to its due date; a missing end is said, not drawn", () => {
  const now = new Date(2026, 10, 28, 12).getTime();
  const span = milestoneSpan(new Date(2026, 10, 22, 9).toISOString(), "2026-12-07", now);
  assert.equal(span.setLabel, "11-22");
  assert.equal(span.dueLabel, "12-07");
  assert.equal(span.daysLeft, 9);
  assert.equal(span.words, "还有 9 天");
  assert.ok(span.percent! > 35 && span.percent! < 45);
  assert.match(span.label, /从 11-22 定下到 12-07 到期，已过 6 天，还有 9 天/);
  const late = milestoneSpan(new Date(2026, 10, 1).toISOString(), "2026-11-25", now);
  assert.equal(late.words, "已过 3 天");
  assert.equal(late.percent, 100);
  assert.equal(milestoneSpan(new Date(2026, 10, 1).toISOString(), "2026-11-28", now).words, "今天到期");
  const noStart = milestoneSpan(null, "2026-12-07", now);
  assert.equal(noStart.percent, null);
  assert.match(noStart.label, /定下的日子没有读到/);
  const noDue = milestoneSpan(new Date(2026, 10, 1).toISOString(), null, now);
  assert.deepEqual([noDue.percent, noDue.daysLeft, noDue.words], [null, null, "没有登记到期日"]);
});

test("closing a task is one event: the revision that sets it done is not listed beside its closure", () => {
  const closure = (fields: Record<string, unknown>) => ({ projectId: "p", id: "c1", taskId: "t", taskRevisionId: "r3", deliveryId: "d1", acceptanceResult: "met", acceptanceEvidence: "", reason: "", actorId: "lead", createdAt: "2026-11-05T00:00:00Z", ...fields }) as never;
  const revisions = [
    { id: "r1", version: 1, state: "todo" as const, actorId: "lead", createdAt: "2026-11-01T00:00:00Z" },
    { id: "r2", version: 2, state: "in_progress" as const, actorId: "lead", createdAt: "2026-11-02T00:00:00Z" },
    { id: "r3", version: 3, state: "done" as const, actorId: "lead", createdAt: "2026-11-05T00:00:00Z" },
  ];
  const texts = (closures: never[]) => progressEvents({ revisions, assignments: null, deliveries: [], observations: [], closures, agentKey: () => "" }).map(item => item.text);
  assert.deepEqual(texts([closure({})]), ["新建了任务", "把任务改为“进行中”", "关闭了任务，记录验收已满足"], "the closure names the revision: one event");
  assert.deepEqual(texts([closure({ taskRevisionId: "other" })]), ["新建了任务", "把任务改为“进行中”", "关闭了任务，记录验收已满足"], "written at the same instant: one event too");
  assert.deepEqual(texts([closure({ deliveryId: null })]).at(-1), "关闭了任务（凭决定，没有交付）", "a closure by decision says so");
  // Without a closure record the change of state is what the page knows, and is listed.
  assert.equal(texts([]).at(-1), "把任务改为“已完成”");
});

test("a delivery nobody answered yet is waiting for acceptance, unless its technical check failed: then it never entered acceptance", async () => {
  const { unansweredDeliveryKind } = await import("../src/features/workflow/taskPagePresentation.ts");
  assert.equal(unansweredDeliveryKind({ technicalResult: "passed" }, null), "waiting");
  assert.equal(unansweredDeliveryKind({ technicalResult: "failed" }, null), "check-failed");
  assert.equal(unansweredDeliveryKind({ technicalResult: "failed" }, { result: "used" }), null, "a delivery with an answer of its own is neither");
  assert.equal(unansweredDeliveryKind({ technicalResult: "passed" }, { result: "failed" }), null);
});
