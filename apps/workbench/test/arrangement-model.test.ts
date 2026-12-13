import assert from "node:assert/strict";
import test from "node:test";
import type { ObservedRole, ObservedSession } from "@evoloop/contracts/session-observation";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { ResidentQueue } from "@evoloop/contracts/queues";
import {
  buildArrangement, freeAgents, freeCapacity, dueSoonMs, staleAssignment, type ArrangementEvidence,
} from "../src/features/sessions/arrangementModel.ts";
import { boardPhaseText, personalPhaseText, queuePhaseText } from "../src/features/sessions/arrangementPresentation.ts";
import { doingLine } from "../src/features/sessions/teamNowPresentation.ts";

const stamp = "2026-11-09T00:00:00.000Z";
const now = Date.parse(stamp);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const role = (templateKey: string | null = null): ObservedRole => ({
  id: templateKey ?? "role", title: templateKey === "lead" ? "统筹" : "实现", state: "active", roleClass: "business", templateKey, responsibility: "",
});
const agent = (n: number, busy: boolean | null, roles: ObservedRole[] = [role()]): ObservedSession => ({
  key: `owned:${id(n)}`, target: { kind: "owned", sessionId: id(n) }, aliases: [], title: `智能体${n}`, profile: null,
  kind: "owned", roles, membership: "current", membershipReason: "verified", runtimeState: "ready", busy,
  currentTask: null, latestBusinessRun: null, lastProgressAt: null,
  capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "manual-handoff" },
    open: { available: false, reason: null, ref: null }, interrupt: { available: false, reason: null },
    close: { available: false, reason: null } },
  source: { kind: "session", id: id(n), revision: null, evidence: "project-record", href: "" },
  metadata: { generatedAt: stamp, sourceObservedAt: null, partial: false, limitations: [] },
});
const task = (n: number, fields: Partial<LeaderWorkTask> & { to?: number }): LeaderWorkTask => {
  const { to, ...rest } = fields;
  return {
    kind: "task", taskId: id(100 + n), version: 1, currentRevisionId: id(100 + n), workChangeSequence: 1, title: `任务${n}`,
    taskKind: "implementation", taskState: "in_progress", phase: "ready", nextAction: "",
    responsible: { kind: "role", id: "role", label: "实现" },
    assignment: to === undefined ? null : { state: "accepted", targetKind: "owned", targetId: id(to), recipientActorId: null },
    latestRun: null, delivery: null, pendingImpactCount: 0, queueHold: null, goal: null, stage: null, plan: null,
    dependencies: [], dependencyVersion: 0, review: null,
    dates: { createdAt: stamp, businessChangedAt: stamp, startedAt: null, completedAt: null, observedAt: stamp },
    timing: undefined as unknown as LeaderWorkTask["timing"], actionKey: `task:${n}`,
    ...rest,
  };
};
const complete: ArrangementEvidence = { tasksComplete: true, queuesRead: true, directoryComplete: true };
const queue = (entries: Array<{ session: number; task: number; position: number; state?: "queued" | "held" | "claimed" }>,
  adoptedVersion: number | null = 1): ResidentQueue => ({
  projectId: "p", id: "q", version: 1, adoptedVersion, maxRuns: 5, reason: "", actorId: "lead",
  entries: entries.map((entry, index) => ({
    projectId: "p", queueId: "q", id: `e${index}`, taskId: id(100 + entry.task), taskRevisionId: id(100 + entry.task),
    sourceInputJson: "{}", sessionId: id(entry.session), roleId: "role", position: entry.position, dependsOn: [],
    consumerId: "c", useRequired: false, releaseRule: "accepted" as never, state: entry.state ?? "queued",
    holdCode: entry.state === "held" ? "dependency" : null, holdReason: null, claimId: null, version: 1,
  })),
});

test("the board puts each open Task under its assigned agent and keeps unassigned ones apart", () => {
  const board = buildArrangement([agent(1, true), agent(2, false), agent(3, null)], [
    task(1, { to: 1, phase: "running" }),
    task(2, { to: 1, phase: "awaiting_acceptance", responsible: { kind: "consumer", id: "c", label: "消费者" } }),
    task(3, { phase: "unassigned" }),
    task(4, { to: 1, phase: "closed", taskState: "done" }),
    task(5, { to: 9, phase: "running" }),
    task(6, { assignment: { state: "released", targetKind: "owned", targetId: id(2), recipientActorId: null }, phase: "awaiting_assignment" }),
  ], [queue([{ session: 2, task: 7, position: 1 }, { session: 2, task: 3, position: 0, state: "held" }, { session: 1, task: 1, position: 2 },
    { session: 2, task: 8, position: 3, state: "claimed" }])], now, complete);
  const [first, ...others] = board.rows;
  assert.equal(first!.session.title, "智能体1");
  assert.deepEqual(first!.running.map(item => item.title), ["任务1"]);
  assert.deepEqual(first!.assigned.map(item => item.title), ["任务2"], "closed Tasks are not counted");
  assert.deepEqual(first!.queued, [], "a queued Task already listed under the agent is not repeated");
  const second = others.find(row => row.session.title === "智能体2")!;
  assert.deepEqual(second.queued.map(item => [item.title, item.held]), [["任务3", true], ["任务名称待核对", false]],
    "queue entries keep their order, unknown titles say so, claimed entries are not waiting");
  assert.deepEqual(board.unassigned.map(item => item.title), ["任务6"], "only the released assignment is unassigned, not the held queue entry");
  assert.deepEqual(board.elsewhere.map(group => [group.label, group.tasks.map(item => item.title)]),
    [["受管智能体 · 不在当前目录", ["任务5"]]], "work held by an agent outside the directory stays visible");
  assert.equal(board.rows.find(row => row.session.title === "智能体3")!.load, "unknown", "unknown occupation is never idle");
});

test("risks are only what the records prove", () => {
  const board = buildArrangement([agent(1, true), agent(2, false)], [
    task(1, { to: 1, phase: "running" }),
    task(2, { to: 1, phase: "running" }),
    task(3, { to: 2, phase: "running", dependencies: [
      { taskId: id(201), title: "前置甲", state: "in_progress", currentRevisionId: id(201), acceptanceSatisfied: false },
      { taskId: id(202), title: "前置乙", state: "done", currentRevisionId: id(202), acceptanceSatisfied: true },
    ] }),
    task(4, { phase: "ready", dependencies: [
      { taskId: id(203), title: "前置丙", state: "todo", currentRevisionId: id(203), acceptanceSatisfied: false },
    ] }),
    task(5, { phase: "ready", plan: { plannedStartAt: null, dueAt: "2026-11-08T00:00:00.000Z", priority: 1 } }),
    task(6, { phase: "ready", plan: { plannedStartAt: null, dueAt: new Date(now + dueSoonMs - 1000).toISOString(), priority: 2 } }),
    task(7, { phase: "ready", plan: { plannedStartAt: null, dueAt: new Date(now + dueSoonMs + 1000).toISOString(), priority: 2 } }),
    task(8, { phase: "awaiting_acceptance", responsible: { kind: "unknown", id: null, label: "下一责任未登记" } }),
  ], [], now, complete);
  assert.deepEqual(board.risks.map(risk => [risk.kind, risk.title]), [
    ["parallel", "智能体1 同时有 2 项进行中的任务"],
    ["dependency", "「任务3」已开始，但依赖还没通过验收"],
    ["overdue", "「任务5」已过截止时间"],
    ["no_acceptor", "「任务8」待验收，但下一责任未登记"],
  ], "a ready Task waiting on its dependency is not a conflict");
  assert.equal(board.risks[1]!.detail, "依赖「前置甲」");
  assert.equal(board.rows[0]!.load, "overloaded");
  assert.deepEqual(board.dueSoon.map(item => item.title), ["任务6"], "only open Tasks due within three days");
});

test("free agents exclude the Leader and anyone with assigned or queued work", () => {
  const leader = agent(1, false, [role("lead")]);
  const board = buildArrangement([leader, agent(2, false), agent(3, false), agent(4, false)],
    [task(1, { to: 3, phase: "awaiting_delivery" })], [queue([{ session: 4, task: 2, position: 0 }])], now, complete);
  assert.equal(board.leader?.title, "智能体1");
  assert.deepEqual(freeAgents(board).map(row => row.session.title), ["智能体2"]);
});

test("a dependency counts by the server's acceptance gate, not by its state", () => {
  const board = buildArrangement([agent(1, true)], [
    task(1, { to: 1, phase: "running", dependencies: [
      { taskId: id(201), title: "已完成未验收", state: "done", currentRevisionId: id(201), acceptanceSatisfied: false },
    ] }),
    task(2, { to: 1, phase: "awaiting_delivery", dependencies: [
      { taskId: id(202), title: "队列已放行", state: "in_progress", currentRevisionId: id(202), acceptanceSatisfied: true },
    ] }),
  ], [], now, complete);
  assert.deepEqual(board.risks.map(risk => [risk.kind, risk.detail]), [["dependency", "依赖「已完成未验收」"]]);
});

test("nobody is free while Tasks or queues are unread or incomplete", () => {
  const sessions = [agent(1, false), agent(2, false), agent(3, true)];
  for (const evidence of [
    { ...complete, tasksComplete: false },
    { ...complete, queuesRead: false },
  ]) {
    const board = buildArrangement(sessions, [], [], now, evidence);
    assert.deepEqual(freeAgents(board), [], JSON.stringify(evidence));
    assert.deepEqual(board.rows.map(row => row.load), ["busy", "unknown", "unknown"], "in-flight work is still proven");
    assert.equal(freeCapacity(board).judged, false);
  }
  assert.deepEqual(freeCapacity(buildArrangement(sessions, [], [], now, complete)).free.map(row => row.session.title), ["智能体1", "智能体2"]);
});

test("a managed agent that is closing or whose lifecycle is unchecked is not free", () => {
  const closing = { ...agent(1, false), runtimeState: "closing" };
  const unchecked = { ...agent(2, false), runtimeState: "unknown" };
  const board = buildArrangement([closing, unchecked, agent(3, false)], [], [], now, complete);
  assert.deepEqual(board.rows.map(row => [row.session.title, row.load]),
    [["智能体1", "unknown"], ["智能体2", "unknown"], ["智能体3", "idle"]]);
  assert.deepEqual(freeAgents(board).map(row => row.session.title), ["智能体3"]);
  assert.deepEqual(freeCapacity(board), { judged: true, free: freeAgents(board), others: 3, unknown: 2, unusable: 0 });
});

test("entries of a queue that is not adopted are not queued work", () => {
  const board = buildArrangement([agent(1, false)], [], [queue([{ session: 1, task: 1, position: 0 }], null)], now, complete);
  assert.deepEqual(board.rows[0]!.queued, []);
  assert.deepEqual(freeAgents(board).map(row => row.session.title), ["智能体1"]);
});

test("a queue claim places its Task under the claiming agent instead of 没有承接者", () => {
  const board = buildArrangement([agent(1, true)], [task(1, { phase: "running" }), task(2, { phase: "unassigned" })],
    [queue([{ session: 1, task: 1, position: 0, state: "claimed" }], null)], now, complete);
  assert.deepEqual(board.rows[0]!.running.map(item => item.title), ["任务1"]);
  assert.deepEqual(board.unassigned.map(item => item.title), ["任务2"]);
  assert.deepEqual([...board.claimed], [id(101)]);
});

test("work recorded against another attachment of the same agent stays on its row", () => {
  const merged = { ...agent(1, false), aliases: [{ kind: "owned" as const, sessionId: id(11) }] };
  const board = buildArrangement([merged], [task(1, { to: 11, phase: "awaiting_acceptance" })], [], now, complete);
  assert.deepEqual(board.rows[0]!.assigned.map(item => item.title), ["任务1"]);
  assert.deepEqual(board.elsewhere, []);
});

test("an assignee missing from a directory read up to its limit is 未读到, not outside the directory", () => {
  const tasks = [task(1, { to: 9, phase: "running" }), task(2, { phase: "ready",
    assignment: { state: "accepted", targetKind: "external", targetId: "link-1", recipientActorId: null } })];
  assert.deepEqual(buildArrangement([agent(1, false)], tasks, [], now, { ...complete, directoryComplete: false })
    .elsewhere.map(group => group.label), ["受管智能体 · 未读到", "外部接入 · 未读到"]);
  assert.deepEqual(buildArrangement([agent(1, false)], tasks, [], now, complete)
    .elsewhere.map(group => group.label), ["受管智能体 · 不在当前目录", "外部接入 · 不在当前目录"]);
});

test("an assignment the server would refuse next is a risk to reassign; the normal flow's new revisions are not", () => {
  const old = id(900);
  const fixedTo = (state: "assigned" | "accepted" | "released", revision?: string, targetKind: "owned" | "external" = "owned") =>
    ({ state, targetKind, targetId: id(1), recipientActorId: null, ...(revision ? { taskRevisionId: revision } : {}) });
  const read = { read: true, claimed: false };
  // Next step is a dispatch, and the server would answer ASSIGNMENT_STALE.
  const waiting = task(1, { phase: "awaiting_assignment", assignment: fixedTo("assigned", old) });
  const ready = task(2, { phase: "ready", assignment: fixedTo("accepted", old) });
  const rework = task(3, { phase: "rework", assignment: fixedTo("accepted", old) });
  // The normal flow: delivery.record made a revision; a run was dispatched after acceptance; both leave the assignment behind.
  const delivered = task(4, { phase: "awaiting_acceptance", assignment: fixedTo("accepted", old) });
  const running = task(5, { phase: "running", assignment: fixedTo("accepted", old) });
  const awaitingDelivery = task(6, { phase: "awaiting_delivery", assignment: fixedTo("accepted", old) });
  // Not provable or not the server's rule.
  const current = task(7, { phase: "awaiting_assignment", assignment: fixedTo("assigned", id(107)) });
  const unknown = task(8, { phase: "awaiting_assignment", assignment: fixedTo("assigned") });
  const released = task(9, { phase: "unassigned", assignment: fixedTo("released", old) });
  const external = task(10, { phase: "ready", assignment: fixedTo("accepted", old, "external") });
  assert.equal(staleAssignment(waiting, read), "assigned");
  assert.equal(staleAssignment(ready, read), "accepted");
  assert.equal(staleAssignment(rework, read), "accepted", "返工: the next dispatch would be refused");
  assert.equal(staleAssignment(delivered, read), null, "a delivery makes a new revision; waiting for acceptance is not stale");
  assert.equal(staleAssignment(running, read), null, "accepted, then dispatched: the run carries on");
  assert.equal(staleAssignment(awaitingDelivery, read), null);
  assert.equal(staleAssignment(current, read), null);
  assert.equal(staleAssignment(unknown, read), null, "a server that does not say the revision proves nothing");
  assert.equal(staleAssignment(released, read), null, "a released assignment is not waiting for anyone");
  assert.equal(staleAssignment(external, read), null, "an accepted external assignment: evoLoop never dispatches it and nothing refuses it");

  // 已分派 follows the acknowledgement rule (BASELINE_CHANGED), owned or external, in any phase.
  const externalAssigned = task(11, { phase: "awaiting_assignment", assignment: fixedTo("assigned", old, "external") });
  const ownedAssignedRunning = task(12, { phase: "running", assignment: fixedTo("assigned", old) });
  assert.equal(staleAssignment(externalAssigned, read), "assigned", "an external agent can no longer take it on");
  assert.equal(staleAssignment(externalAssigned, { read: false, claimed: false }), "assigned", "queues play no part for an external target");
  assert.equal(staleAssignment(task(13, { phase: "ready", assignment: fixedTo("assigned", id(113), "external") }), read), null, "same revision");
  assert.equal(staleAssignment(ownedAssignedRunning, read), "assigned", "an observed acceptance is refused once the revision moved");
  assert.equal(staleAssignment(ownedAssignedRunning, { read: true, claimed: true }), null,
    "a queue claim's run may be acknowledged by its owned recipient (the server's one exception)");
  assert.equal(staleAssignment(ownedAssignedRunning, { read: false, claimed: false }), null, "unread queues: that exception cannot be ruled out");
  assert.equal(staleAssignment(ready, { read: true, claimed: true }), null, "a dispatch from a queue claim keeps its own frozen input");
  assert.equal(staleAssignment(ready, { read: false, claimed: false }), null, "unread queues: a claim cannot be ruled out");

  const tasks = [waiting, ready, rework, delivered, running, awaitingDelivery, current, unknown, released];
  const board = buildArrangement([agent(1, false)], tasks, [], now, complete);
  assert.deepEqual(board.risks.map(risk => [risk.kind, risk.title]), [
    ["stale_assignment", "「任务1」的分派是按旧版任务做的，要重新指定"],
    ["stale_assignment", "「任务2」的接手是按旧版任务做的，要重新指定"],
    ["stale_assignment", "「任务3」的接手是按旧版任务做的，要重新指定"],
  ]);
  assert.deepEqual([...board.stale.keys()], [waiting.taskId, ready.taskId, rework.taskId]);
  assert.ok(board.rows[0]!.assigned.some(item => item.title === "任务1"), "the stale work stays on the agent's row");
  assert.deepEqual(buildArrangement([agent(1, false)], tasks, [queue([{ session: 1, task: 2, position: 0, state: "claimed" }])], now, complete)
    .risks.map(risk => risk.taskIds[0]), [waiting.taskId, rework.taskId], "a claimed queue entry dispatches without the stale check");
  assert.deepEqual(buildArrangement([agent(1, false)], tasks, [], now, { ...complete, queuesRead: false }).risks
    .filter(risk => risk.kind === "stale_assignment"), [], "without the queues nothing owned is concluded");
  const withExternal = buildArrangement([agent(1, false)], [...tasks, externalAssigned], [], now, { ...complete, queuesRead: false });
  assert.deepEqual(withExternal.risks.filter(risk => risk.kind === "stale_assignment").map(risk => [risk.title, risk.detail]),
    [["「任务11」的分派是按旧版任务做的，要重新指定", "任务修订已变化，按原来的分派确认接手会被拒绝"]]);
  assert.equal(boardPhaseText(externalAssigned, withExternal.stale.get(externalAssigned.taskId)), "分派是按旧版任务做的 · 要重新指定");
  assert.equal(boardPhaseText(waiting, board.stale.get(waiting.taskId)), "分派是按旧版任务做的 · 要重新指定");
  assert.equal(boardPhaseText(ready, board.stale.get(ready.taskId)), "接手是按旧版任务做的 · 要重新指定");
  assert.equal(boardPhaseText(delivered, board.stale.get(delivered.taskId)), "待验收");
  assert.equal(boardPhaseText(current, board.stale.get(current.taskId)), "待接手");
});

test("a submitted personal reply still waiting for its dispatcher is not a request to assign an agent", () => {
  const reply = task(1, { taskState: "todo", phase: "unassigned",
    personalHandoff: { state: "submitted", recipientActorId: "member", version: 3, taskRevisionId: id(101), reviewBy: "dispatcher" },
    plan: { plannedStartAt: null, dueAt: new Date(now + 1000).toISOString(), priority: 1 } });
  const board = buildArrangement([], [reply], [], now, complete);
  assert.deepEqual(board.unassigned.map(item => item.title), []);
  assert.deepEqual([...board.personal.values()], [{ task: reply, state: "submitted", actorId: "dispatcher" }]);
  assert.deepEqual(board.rows, []);
  assert.deepEqual(board.elsewhere, []);
  assert.deepEqual(board.dueSoon, [reply]);
});

test("personal work stays distinct from Session load, including blocked replies and changes of revision", () => {
  const person = (n: number, state: "assigned" | "accepted" | "returned", phase: LeaderWorkTask["phase"], old = false) =>
    task(n, { phase, personalHandoff: { state, recipientActorId: "member", version: 2, taskRevisionId: old ? id(99) : id(100 + n),
      ...(state === "returned" ? { reviewBy: "dispatcher" } : {}) } });
  const board = buildArrangement([agent(1, false)], [
    person(1, "assigned", "awaiting_assignment"), person(2, "accepted", "ready"), person(3, "returned", "blocked"),
    person(4, "assigned", "blocked", true), person(5, "accepted", "blocked", true), person(6, "accepted", "blocked"),
  ], [], now, complete);
  assert.deepEqual(board.unassigned, []);
  assert.deepEqual(freeAgents(board).map(row => row.session.title), ["智能体1"]);
  const entries = [...board.personal.values()];
  assert.deepEqual(entries.map(item => [item.state, item.actorId]), [
    ["assigned", "member"], ["accepted", "member"], ["returned", "dispatcher"], ["stale", "member"], ["stale", "member"], ["accepted", "member"],
  ]);
  const labels = entries.map(item => personalPhaseText(item, "你"));
  assert.match(labels[0]!, /等你确认接手/);
  assert.match(labels[1]!, /你已接手，待提交证据/);
  assert.match(labels[2]!, /受阻.*已退回.*派单人核对原因并重新安排.*你/);
  for (const label of labels.slice(3, 5)) assert.match(label, /任务已改版.*退回或撤销/);
  assert.match(labels[5]!, /受阻.*你已接手/);
  assert.doesNotMatch(labels[5]!, /待提交证据/);
});

test("history never reopens review, and a concrete assignment or claim keeps its own place", () => {
  const handoff = { state: "submitted" as const, recipientActorId: "member", version: 3, taskRevisionId: id(101) };
  const reply = { ...handoff, reviewBy: "dispatcher" };
  const board = buildArrangement([agent(1, false)], [
    task(1, { personalHandoff: handoff }), task(2, { personalHandoff: reply }),
    task(3, { personalHandoff: { ...handoff, state: "released", taskRevisionId: id(103) } }), task(4, {}),
    task(5, { to: 1, personalHandoff: { ...reply, taskRevisionId: id(105) } }),
    task(6, { phase: "running", personalHandoff: { ...handoff, state: "accepted", taskRevisionId: id(106) } }),
    task(7, { taskState: "done", personalHandoff: { ...reply, taskRevisionId: id(107) } }),
    task(8, { taskState: "cancelled", personalHandoff: { ...handoff, state: "assigned", taskRevisionId: id(108) } }),
    task(9, { to: 2, personalHandoff: { ...reply, taskRevisionId: id(109) } }),
  ], [queue([{ session: 1, task: 6, position: 0, state: "claimed" }])], now, complete);
  assert.equal(board.personal.size, 0);
  assert.deepEqual(board.unassigned.map(item => item.title), ["任务1", "任务2", "任务3", "任务4"]);
  assert.deepEqual(board.rows[0]!.assigned.map(item => item.title), ["任务5"]);
  assert.deepEqual(board.rows[0]!.running.map(item => item.title), ["任务6"]);
  assert.deepEqual(board.elsewhere[0]!.tasks.map(item => item.title), ["任务9"]);
});

test("a Session line after a personal reply is queued once, not unassigned or already running", () => {
  const queued = task(1, { taskState: "todo", phase: "unassigned", sessionLine: { sessionId: id(1), state: "queued" },
    personalHandoff: { state: "submitted", recipientActorId: "member", version: 3, taskRevisionId: id(101) } });
  const board = buildArrangement([agent(1, false)], [queued], [], now, complete);
  assert.deepEqual(board.unassigned.map(item => item.title), []);
  assert.deepEqual(board.rows[0]!.queued.map(item => item.title), ["任务1"]);
  assert.deepEqual(board.rows[0]!.running, []);
  assert.deepEqual(board.rows[0]!.assigned, []);
  assert.equal(board.personal.size, 0);
  assert.equal(freeAgents(board).length, 0);
});

test("an adopted resident queue holding this revision does not ask for a second assignment", () => {
  const board = buildArrangement([agent(1, false)], [task(1, { phase: "unassigned" })],
    [queue([{ session: 1, task: 1, position: 0, state: "held" }])], now, complete);
  assert.deepEqual(board.unassigned.map(item => item.title), []);
  assert.deepEqual(board.rows[0]!.queued.map(item => item.title), ["任务1"]);
});

test("a stale personal handoff is a risk until return or release", () => {
  const board = buildArrangement([], [task(1, { phase: "blocked",
    personalHandoff: { state: "accepted", recipientActorId: "member", version: 2, taskRevisionId: id(99) } })], [], now, complete);
  assert.deepEqual(board.risks.map(risk => risk.kind), ["stale_handoff"]);
  assert.match(board.risks[0]!.title, /退回或撤销/);
  assert.doesNotMatch(board.risks[0]!.title, /重新指定/);
});

test("line state, not a guessed rank or a historical reply, reaches the agent row and approaching deadline", () => {
  for (const [state, caption] of [["queued", "已排队，等按顺序接手"], ["starting", "已轮到，等确认接手"], ["suspended", "队伍已暂停，等恢复后接手"]] as const) {
    const item = task(1, { phase: "unassigned", sessionLine: { sessionId: id(1), state },
      ...(state === "starting" ? { personalHandoff: { state: "returned" as const, recipientActorId: "member", version: 2, taskRevisionId: id(99) } } : {}),
      plan: { plannedStartAt: null, dueAt: new Date(now + 1000).toISOString(), priority: 1 } });
    const board = buildArrangement([agent(1, false)], [item], [], now, { ...complete, queuesRead: false });
    assert.deepEqual([board.unassigned.length, board.personal.size, board.rows[0]!.queued.length], [0, 0, 1]);
    assert.equal(doingLine(board.rows[0]!, "idle", true)?.phase, caption);
    assert.equal(queuePhaseText(board.waiting.get(board.dueSoon[0]!.taskId)!), caption);
    assert.equal(board.risks.length, 0);
  }
});

test("a concrete assignment or claim beats a line, and a line beats an overlapping queue snapshot", () => {
  const line = { sessionId: id(2), state: "queued" as const, position: 4 };
  const board = buildArrangement([agent(1, false), agent(2, false)], [
    task(1, { to: 1, sessionLine: line }), task(2, { sessionLine: line, phase: "running" }),
    task(3, { sessionLine: line, phase: "unassigned" }), task(4, { sessionLine: { ...line, sessionId: id(9) } }),
    task(5, { taskState: "done", sessionLine: line }),
  ], [queue([{ session: 1, task: 2, position: 0, state: "claimed" }, { session: 1, task: 3, position: 1 }])], now, complete);
  assert.deepEqual(board.rows.map(row => [row.assigned.length, row.running.length, row.queued.length]), [[1, 1, 0], [0, 0, 1]]);
  assert.equal(queuePhaseText(board.rows[1]!.queued[0]!), "排队第 4 位");
  assert.deepEqual(board.elsewhere[0]!.tasks.map(item => item.title), ["任务4"]);
  assert.deepEqual([...board.waiting.keys()].sort(), [id(103), id(104)]);
  assert.deepEqual(board.unassigned, []);
});

test("a stale resident entry or an unadopted queue is not evidence of current placement", () => {
  const board = buildArrangement([agent(1, false)], [
    task(1, { phase: "unassigned", currentRevisionId: id(999) }), task(2, { phase: "unassigned" }),
    task(3, { phase: "unassigned" }),
  ], [queue([{ session: 1, task: 1, position: 0 }, { session: 1, task: 3, position: 1 }]),
    queue([{ session: 1, task: 2, position: 0 }], null)], now, complete);
  assert.deepEqual(board.unassigned.map(item => item.title), ["任务1", "任务2"]);
  assert.deepEqual([...board.checkQueue], [id(101), id(102)]);
  assert.deepEqual(board.rows[0]!.queued.map(item => item.title), ["任务3"]);
});

test("only resident queue positions need converting to a one-based rank", () => {
  const board = buildArrangement([agent(1, false)], [
    task(1, {}), task(2, {}), task(3, { sessionLine: { sessionId: id(1), state: "queued", position: 1 } }),
  ], [queue([{ session: 1, task: 1, position: 0 }, { session: 1, task: 2, position: 1, state: "held" }])], now, complete);
  const labels = [1, 2, 3].map(n => queuePhaseText(board.waiting.get(id(100 + n))!));
  assert.deepEqual(labels, ["排队第 1 位", "排队第 2 位 · 暂停中", "排队第 1 位"]);
});

test("check the queue before suggesting work on unplaced ready Tasks, without overriding other facts", () => {
  const plan = { plannedStartAt: null, dueAt: new Date(now + 1000).toISOString(), priority: 1 };
  const tasks = [task(1, { phase: "ready", plan }), task(2, { phase: "unassigned", plan }),
    task(3, { phase: "unknown", plan }), task(4, { phase: "blocked", plan }), task(5, { to: 1, plan }),
    task(6, { plan, personalHandoff: { state: "accepted", recipientActorId: "member", version: 2, taskRevisionId: id(106) } })];
  for (const evidence of [{ ...complete, queuesRead: false }, { ...complete, queuesStale: true }]) {
    const board = buildArrangement([agent(1, false)], tasks, [], now, evidence);
    for (const list of [board.unassigned, board.dueSoon])
      assert.deepEqual(list.filter(item => board.checkQueue.has(item.taskId)).map(item => item.title), ["任务1", "任务2"]);
  }
  const entries = tasks.map((_, i) => ({ session: 1, task: i + 1, position: i }));
  for (const resident of [queue(entries, null), queue(entries)]) {
    for (const entry of resident.entries) if (resident.adoptedVersion) entry.taskRevisionId = id(99);
    const board = buildArrangement([agent(1, false)], tasks, [resident], now, complete);
    assert.deepEqual([...board.checkQueue], [id(101), id(102)]);
  }
  assert.equal(buildArrangement([], tasks, [], now, complete).checkQueue.size, 0);
});

test("two adopted queues retain both placements and neither target is counted as free", () => {
  const item = task(1, { phase: "unassigned", plan: { plannedStartAt: null, dueAt: new Date(now + 1000).toISOString(), priority: 1 } });
  const first = queue([{ session: 1, task: 1, position: 0 }]);
  const second = queue([{ session: 2, task: 1, position: 2, state: "held" }]);
  second.id = "another";
  second.entries[0]!.queueId = second.id;
  for (const queues of [[first, second], [second, first]]) {
    const board = buildArrangement([agent(1, false), agent(2, false)], [item], queues, now, complete);
    assert.deepEqual(freeAgents(board).map(row => row.session.title), []);
    assert.deepEqual(board.rows.map(row => row.queued.map(entry => entry.position)), [[1], [3]]);
    assert.deepEqual(board.unassigned, []);
    assert.deepEqual(board.dueSoon, [item]);
    for (const row of board.rows) assert.match(queuePhaseText(row.queued[0]!), /多个队列.*核对/);
    assert.match(queuePhaseText(board.waiting.get(item.taskId)!), /多个队列.*核对/);
    assert.doesNotMatch(queuePhaseText(board.waiting.get(item.taskId)!), /第 .* 位/);
  }
});

test("a queue placement keeps the Task phase without claiming that its target is running it", () => {
  for (const [phase, label] of [["unknown", /结果未知.*不要重复派发/], ["running", /任务运行中/], ["awaiting_acceptance", /待验收/]] as const) {
    const item = task(1, { phase, plan: { plannedStartAt: null, dueAt: new Date(now + 1000).toISOString(), priority: 1 } });
    const board = buildArrangement([agent(1, false)], [item], [queue([{ session: 1, task: 1, position: 0, state: "held" }])], now, complete);
    assert.deepEqual(board.rows[0]!.running, []);
    for (const queued of [board.rows[0]!.queued[0]!, board.waiting.get(board.dueSoon[0]!.taskId)!]) {
      assert.match(queuePhaseText(queued), label);
      assert.match(queuePhaseText(queued), /第 1 位.*暂停/);
    }
  }
});

test("a kept claim cannot displace a fresh reply, and a fresh claim beats a kept reply", () => {
  const reply = task(1, { phase: "unassigned",
    personalHandoff: { state: "submitted", recipientActorId: "member", version: 3, taskRevisionId: id(101), reviewBy: "dispatcher" } });
  const claim = queue([{ session: 1, task: 1, position: 0, state: "claimed" }]);
  const fresh = buildArrangement([agent(1, false)], [reply], [claim], now, { ...complete, queuesStale: true });
  assert.equal(fresh.personal.get(reply.taskId)?.state, "submitted");
  assert.equal(fresh.claimed.size, 0);
  assert.equal(freeAgents(fresh).length, 0, "discarding an obsolete claim does not prove spare capacity");
  assert.deepEqual(fresh.rows[0]!.assigned, []);
  const kept = buildArrangement([agent(1, false)], [reply, task(2, { phase: "ready" })], [claim], now, { ...complete, tasksStale: true });
  assert.equal(kept.personal.size, 0);
  assert.ok(kept.claimed.has(reply.taskId));
  assert.ok(kept.checkQueue.has(id(102)));
});

// The board's grouping that arrangement-personal-ci-browser.test.ts used to check on the 统筹安排 page. That page now opens 团队 (PR #668), which does
// not show personal handoffs yet, so the same cases are checked on the model the page was built from.
test("personal replies, a new Session line and genuinely unassigned work stay apart on the board", () => {
  const reply = (n: number, state: "submitted" | "returned") => task(n, { phase: "unassigned",
    plan: { plannedStartAt: null, dueAt: new Date(now + 86400000).toISOString(), priority: 2 },
    responsible: { kind: "user", id: "reader", label: "派单人" },
    personalHandoff: { state, version: state === "submitted" ? 3 : 2, recipientActorId: "fixture-member", taskRevisionId: id(100 + n), reviewBy: "reader" },
  } as Partial<LeaderWorkTask>);
  const submitted = reply(31, "submitted");
  const returned = reply(32, "returned");
  // Dispatched again into a Session line: the old reply is history, the line is where it is now.
  const next = task(33, { phase: "unassigned", sessionLine: { sessionId: id(2), state: "queued" },
    personalHandoff: { state: "returned", version: 2, recipientActorId: "fixture-member", taskRevisionId: id(133) } } as Partial<LeaderWorkTask>);
  // Accepted by a member, then the task was revised: the handoff is stale and a risk.
  const stale = task(34, { phase: "blocked", version: 2, currentRevisionId: id(234),
    personalHandoff: { state: "accepted", version: 2, recipientActorId: "fixture-member", taskRevisionId: id(134) } } as Partial<LeaderWorkTask>);
  const nobody = task(35, { phase: "unassigned" });
  const board = buildArrangement([agent(1, true), agent(2, false)], [submitted, returned, next, stale, nobody], [], now, complete);
  assert.equal(board.personal.get(submitted.taskId)?.state, "submitted");
  assert.equal(board.personal.get(submitted.taskId)?.actorId, "reader", "a reply waits for the dispatcher, not the member");
  assert.equal(board.personal.get(returned.taskId)?.state, "returned");
  assert.equal(board.personal.get(stale.taskId)?.state, "stale");
  assert.equal(board.personal.has(next.taskId), false, "redispatch supersedes a historical reply");
  assert.deepEqual(board.unassigned.map(item => item.taskId), [nobody.taskId], "only the task nobody holds is unassigned");
  assert.equal(board.risks.filter(risk => risk.taskIds.includes(stale.taskId)).length, 1, "the stale handoff is a risk");
  for (const item of [submitted, returned, next]) assert.equal(board.risks.filter(risk => risk.taskIds.includes(item.taskId)).length, 0, item.title);
  assert.match(personalPhaseText(board.personal.get(submitted.taskId)!, "你"), /提交[\s\S]*核对/);
  assert.match(personalPhaseText(board.personal.get(returned.taskId)!, "你"), /退回[\s\S]*核对/);
});
