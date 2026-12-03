// The marks on a row of the task list: the chip in the rail (what waits for the reader, else the milestone's due date, else "outside" in words),
// the milestone label of the table, the header counts of one milestone, the count beside 任务, and the milestone filter's options.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { StageProjectionStage } from "@evoloop/contracts/stage-projection";
import { milestoneLabel, phaseCountsOf, rowMark, sortKeyText } from "../src/features/workflow/taskListModel.ts";
import { rowGlyph } from "../src/features/workflow/taskListPresentation.ts";
import { openTaskCountLabel, openTaskCountText } from "../src/features/workflow/openTaskCount.ts";
import { milestoneOptions } from "../src/features/workflow/taskMilestones.ts";

const task = (overrides: Partial<Task> = {}): Task => ({ projectId: "p", id: "t", version: 1, currentRevisionId: "t-r1", title: "任务", content: "", contentDocumentId: "d",
  contentRevisionId: "dr", kind: "implementation", acceptance: "", owner: "role", state: "in_progress", ...overrides });
const item = (overrides: Partial<LeaderWorkTask> = {}): LeaderWorkTask => ({
  kind: "task", taskId: "t", version: 1, currentRevisionId: "t-r1", workChangeSequence: 1, title: "任务", taskKind: "implementation", taskState: "in_progress",
  phase: "running", nextAction: "", responsible: { kind: "role", id: "role", label: "职责" }, assignment: null, latestRun: null, delivery: null, pendingImpactCount: 0,
  queueHold: null, goal: null, stage: null, plan: null, dependencies: [], dependencyVersion: 0, review: null,
  dates: { createdAt: "2026-11-01T00:00:00Z", businessChangedAt: "2026-11-01T00:00:00Z", startedAt: null, completedAt: null, observedAt: "2026-11-09T00:00:00Z" },
  timing: null as never, actionKey: "k", ...overrides,
});
const stage = { stageId: "s1", deliverable: "你只看简报就能做完当天的决定\n其余", shortName: "三空间", dueOn: "2026-12-07" };
const noDue = () => undefined;

test("a state that waits for the reader comes first, named by what it waits for", () => {
  const waiting = item({ phase: "awaiting_acceptance", responsible: { kind: "consumer", id: "me", label: "验收者" }, stage, stageOwnership: { state: "stage", reason: null } });
  assert.deepEqual(rowMark(task(), waiting, "me", noDue), { kind: "attention", text: "等你验收" });
  assert.deepEqual(rowMark(task(), { ...waiting, phase: "awaiting_close", responsible: { kind: "user", id: "me", label: "用户" } }, "me", noDue), { kind: "attention", text: "等你关闭" });
  assert.deepEqual(rowMark(task(), { ...waiting, phase: "rework" }, "me", noDue), { kind: "attention", text: "等你处理" });
  // The same wait for somebody else is not the reader's: the milestone's date is what the row says.
  assert.deepEqual(rowMark(task(), waiting, "someone", noDue), { kind: "due", text: "12-07", title: "2026-12-07", name: "三空间" });
  // A responsible party without an id (not recorded) is never read as the reader.
  assert.equal(rowMark(task(), { ...waiting, responsible: { kind: "user", id: null, label: "用户" }, stageOwnership: undefined }, "me", noDue), null);
});

test("the milestone's due date as MM-DD; the milestone projection's date wins over the row's own, a missing one says nothing", () => {
  const owned = item({ stage, stageOwnership: { state: "stage", reason: null } });
  assert.deepEqual(rowMark(task(), owned, "me", noDue), { kind: "due", text: "12-07", title: "2026-12-07", name: "三空间" });
  assert.deepEqual(rowMark(task(), owned, "me", id => id === "s1" ? "2026-12-09" : undefined), { kind: "due", text: "12-09", title: "2026-12-09", name: "三空间" });
  assert.equal(rowMark(task(), owned, "me", () => null), null, "the projection lists the milestone without a date: nothing is invented");
  assert.equal(rowMark(task(), { ...owned, stage: { ...stage, dueOn: null } }, "me", noDue), null);
  assert.equal(rowMark(task(), { ...owned, stage: { ...stage, dueOn: "soon" } }, "me", noDue), null, "a date that does not parse is not drawn");
});

test("declared outside every milestone says so in words; a schedule's task says 例行; ownership not recorded says nothing", () => {
  assert.deepEqual(rowMark(task(), item({ stageOwnership: { state: "none", reason: "不属于阶段（日程例行）" } }), "me", noDue), { kind: "outside", text: "例行，不属于里程碑" });
  assert.deepEqual(rowMark(task(), item({ stageOwnership: { state: "none", reason: "运维杂务" } }), "me", noDue), { kind: "outside", text: "不属于里程碑" });
  assert.deepEqual(rowMark(task(), item({ stageOwnership: { state: "none", reason: null } }), "me", noDue), { kind: "outside", text: "不属于里程碑" });
  assert.equal(rowMark(task(), item({ stageOwnership: { state: "unassigned", reason: null } }), "me", noDue), null);
  assert.equal(rowMark(task(), item(), "me", noDue), null, "a service that sends no ownership");
  assert.equal(rowMark(task(), undefined, "me", noDue), null, "no projection read");
  assert.equal(rowMark(task({ state: "done" }), item({ stage, stageOwnership: { state: "stage", reason: null } }), "me", noDue), null, "closed work has no due date to look at");
});

test("the table's milestone label names the milestone with or without a date", () => {
  const owned = item({ stage, stageOwnership: { state: "stage", reason: null } });
  assert.deepEqual(milestoneLabel(task(), owned, noDue), { kind: "stage", name: "三空间", due: { text: "12-07", title: "2026-12-07" } });
  assert.deepEqual(milestoneLabel(task(), { ...owned, stage: { ...stage, dueOn: null } }, noDue), { kind: "stage", name: "三空间", due: null });
  assert.deepEqual(milestoneLabel(task(), { ...owned, stage: { ...stage, shortName: "" } }, noDue), { kind: "stage", name: "你只看简报就能做完当天的决定", due: { text: "12-07", title: "2026-12-07" } });
  assert.equal((milestoneLabel(task(), { ...owned, stage: { ...stage, shortName: "", deliverable: "" } }, noDue) as { name: string }).name, "未命名里程碑");
  assert.deepEqual(milestoneLabel(task(), item({ stageOwnership: { state: "none", reason: null } }), noDue), { kind: "outside", text: "不属于里程碑" });
  assert.equal(milestoneLabel(task(), item({ stageOwnership: { state: "unassigned", reason: null } }), noDue), null);
});

test("header counts of one milestone count the milestone's own open work, by phase and by review mark", () => {
  const owned = (id: string, phase: LeaderWorkTask["phase"], stageId: string | null, extra: Partial<LeaderWorkTask> = {}) =>
    item({ taskId: id, phase, stage: stageId ? { ...stage, stageId } : null, ...extra });
  const review = { reviewId: "r", decision: "deferred" as const, actorId: "a", reason: "", operationId: "o", reviewedChangeSequence: 1, at: "2026-11-01T00:00:00Z" };
  const items = [owned("1", "running", "s1"), owned("2", "running", "s1"), owned("3", "blocked", "s1", { review }), owned("4", "running", "s2"), owned("5", "ready", null)];
  assert.deepEqual(phaseCountsOf(items, "s1"), { running: 2, blocked: 1, review_deferred: 1 });
  assert.deepEqual(phaseCountsOf(items, "none"), { ready: 1 });
  assert.deepEqual(phaseCountsOf(items, "missing"), {});
});

test("the count beside 任务 is a number when the open work was read to its end, N+ when it was not, and says which", () => {
  assert.equal(openTaskCountText({ read: 24, complete: true, stale: false }), "24");
  assert.equal(openTaskCountText({ read: 500, complete: false, stale: false }), "500+");
  assert.equal(openTaskCountText({ read: 0, complete: true, stale: false }), "0", "a list read whole with nothing open is a real zero");
  assert.equal(openTaskCountLabel({ read: 24, complete: true, stale: false }), "24 项未完成的任务");
  assert.match(openTaskCountLabel({ read: 500, complete: false, stale: false }), /没有读全/);
  assert.match(openTaskCountLabel({ read: 24, complete: true, stale: true }), /上次读回，当前待核对/);
});

test("the milestone filter lists the main table's milestones, nearest date first, the undated last", () => {
  const make = (id: string, shortName: string | null, dueOn: string | null, inMainTable = true): StageProjectionStage => ({ id, goalId: "g", shortName, dueOn, checkMethod: null, ladderKeys: [],
    state: "active", status: "in_progress", statusLabel: "进行中", latestReview: null, tasks: { inProgress: 0, blocked: 0, notStarted: 0, closed: 0, total: 0 }, inMainTable });
  assert.deepEqual(milestoneOptions([make("c", "无日期", null), make("b", "晚", "2026-12-20"), make("x", "已回看", "2026-11-01", false), make("a", "早", "2026-12-02")]),
    [{ id: "a", name: "早", label: "早 · 12-02" }, { id: "b", name: "晚", label: "晚 · 12-20" }, { id: "c", name: "无日期", label: "无日期 · 未定" }]);
  assert.deepEqual(milestoneOptions([]), []);
});

test("a row's glyph has a shape for every state; a sort says its key beside the chip and the default says nothing", () => {
  assert.equal(rowGlyph("progress").icon, "progress");
  assert.equal(rowGlyph("waiting", "awaiting_acceptance").icon, "shield-check");
  assert.equal(rowGlyph("waiting", "awaiting_acceptance").className, "text-[var(--role-teal)]", "waiting for an acceptance is the drawing's teal shield");
  assert.equal(rowGlyph("waiting", "awaiting_delivery").className, "text-warning", "the other waits keep the amber of waiting");
  // Phases that share the waiting colour differ in shape, so a glance down the rail tells them apart.
  assert.equal(rowGlyph("waiting", "awaiting_delivery").icon, "box");
  assert.equal(rowGlyph("waiting", "awaiting_close").icon, "check");
  assert.equal(rowGlyph("waiting", "awaiting_prerequisite").icon, "clock");
  assert.equal(rowGlyph("blocked", "rework").icon, "cycle");
  assert.equal(rowGlyph("blocked", "blocked").icon, "warning");
  assert.equal(rowGlyph("idle", "unassigned").icon, "person");
  assert.equal(new Set((["awaiting_acceptance", "awaiting_delivery", "rework", "awaiting_close", "unassigned", "blocked"] as const).map(phase => rowGlyph("waiting", phase).icon)).size, 6);
  assert.equal(rowGlyph("done", "awaiting_delivery").icon, "check", "a closed row keeps the tick whatever phase the index last gave");
  assert.equal(rowGlyph("blocked").icon, "warning");
  assert.equal(rowGlyph("idle").icon, "circle");
  assert.equal(rowGlyph("unknown").icon, "help");
  assert.equal(sortKeyText(task(), "default", item()), "");
  assert.equal(sortKeyText(task(), "priority", undefined), "优先级未读回");
  assert.equal(sortKeyText(task(), "priority", item({ plan: { priority: 2, dueAt: null, plannedStartAt: null } })), "P2");
});
