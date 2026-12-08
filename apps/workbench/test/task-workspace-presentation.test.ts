import assert from "node:assert/strict";
import test from "node:test";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import {
  latestChangePresentation, latestProgressPresentation, previousResultText, progressEventName, taskGoal, taskMethodCaption, taskTimestamp, taskType,
} from "../src/features/workflow/taskWorkspacePresentation.ts";
import { scheduledShort } from "../src/features/workflow/taskTimingPresentation.ts";

const stamp = "2026-10-31T08:15:00.000Z";
const item = {
  kind: "task", taskId: "task", version: 2, currentRevisionId: "revision",
  workChangeSequence: 9, title: "Task", taskKind: "research", taskState: "todo", phase: "unassigned",
  nextAction: "等待承接", responsible: { kind: "role", id: "role", label: "负责 Role role" },
  assignment: null, latestRun: null, delivery: null, pendingImpactCount: 0, queueHold: null,
  goal: { goalId: "goal", outcome: "让读者判断下一步" }, stage: null, plan: null,
  dependencies: [], dependencyVersion: 0, review: null,
  dates: { createdAt: stamp, businessChangedAt: stamp, startedAt: null, completedAt: null, observedAt: stamp },
  latestProgress: {
    sequence: 12, entityKind: "delivery", entityId: "delivery", eventName: "交付已登记",
    changedAt: "2026-10-31T09:30:00.000Z",
  },
  actionKey: "task:task:v2:unassigned:9",
} satisfies LeaderWorkTask;

test("Task workspace labels use the current work type and explicit fallback", () => {
  assert.equal(taskType("implementation"), "实施");
  assert.equal(taskType("validation"), "验证");
  assert.equal(taskType(null), "未分类");
  assert.equal(taskMethodCaption("method-prototype-ui"), " · 方法：method-prototype-ui");
  assert.equal(taskMethodCaption("new"), " · 方法：没做过，按三问验收");
  assert.equal(taskMethodCaption(null), "", "a Task that names no method shows nothing");
});

test("Task goal is the explicit stage goal only; the body is never quoted back as a goal", () => {
  assert.equal(taskGoal(item), "让读者判断下一步");
  assert.equal(taskGoal({ ...item, goal: { ...item.goal!, outcome: "  改 `apps/x.ts` 里的显示  " } }), "改 `apps/x.ts` 里的显示", "inline code is kept for rendering");
  assert.equal(taskGoal({ ...item, goal: null }), null, "no stage goal: no goal section, so the first body paragraph is not repeated");
  assert.equal(taskGoal(null), null);
});

test("latest progress distinguishes a real business event from unavailable or missing data", () => {
  const current = latestProgressPresentation(item);
  assert.equal(current.name, "交付已登记");
  assert.equal(current.time, taskTimestamp("2026-10-31T09:30:00.000Z"));
  assert.equal(current.unavailable, false);
  assert.equal(current.missing, false);

  const missing = latestProgressPresentation({ ...item, latestProgress: null });
  assert.equal(missing.name, "未记录");
  assert.equal(missing.missing, true);

  const unavailable = latestProgressPresentation(undefined);
  assert.equal(unavailable.name, "最近进展尚未读回");
  assert.equal(unavailable.unavailable, true);
});

test("latest progress never shows an internal event name", () => {
  assert.equal(progressEventName({ eventName: "交付已登记", entityKind: "delivery" }), "交付已登记");
  assert.equal(progressEventName({ eventName: "task.revised", entityKind: "task" }), "任务内容或状态更新");
  assert.equal(progressEventName({ eventName: "", entityKind: "run" }), "运行状态已更新");
  const raw = latestProgressPresentation({ ...item, latestProgress: { ...item.latestProgress!, eventName: "delivery.recorded" } });
  assert.equal(raw.name, "交付已登记");
  assert.equal(raw.source, "交付已登记");
});

test("最近一次变化 is a time and one word, read from what started the current stage", () => {
  const timing = (stage: string, source: { kind: string; id: string } | null = null) => ({
    createdAt: stamp, publication: { at: null, source: "unknown" as const }, rounds: [], latestEffectiveProgress: null, executionActivity: null, observedAt: stamp,
    current: { stage, startedAt: "2026-12-07T20:04:00.000Z", endedAt: null, source, waitingFor: { kind: "role" as const, id: "role" }, elapsedMs: 1000 },
  }) as unknown as LeaderWorkTask["timing"];
  const local = (iso: string) => { const d = new Date(iso); const pad = (n: number) => String(n).padStart(2, "0"); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  assert.deepEqual(latestChangePresentation({ ...item, timing: timing("unassigned") }), { time: local("2026-12-07T20:04:00.000Z"), fullTime: "2026-12-07T20:04:00.000Z", word: "登记" });
  assert.equal(latestChangePresentation({ ...item, timing: timing("awaiting_acceptance") }).word, "交付");
  assert.equal(latestChangePresentation({ ...item, timing: timing("rework", { kind: "observation", id: "o" }) }).word, "验收退回");
  assert.equal(latestChangePresentation({ ...item, timing: timing("rework", { kind: "run", id: "r" }) }).word, "执行结束", "a run that ended without delivering is not a new rejection");
  assert.equal(latestChangePresentation({ ...item, timing: timing("awaiting_run") }).word, "分派", "not yet taken until the agent confirms");
  assert.equal(latestChangePresentation({ ...item, timing: timing("running"), assignment: { state: "accepted" } as LeaderWorkTask["assignment"] }).word, "接手");
  assert.equal(latestChangePresentation({ ...item, timing: timing("closed") }).word, "关闭");
  // A stage that says nothing: the latest event, in one word.
  assert.equal(latestChangePresentation({ ...item, timing: timing("unknown") }).word, "交付");
  assert.equal(latestChangePresentation({ ...item, latestProgress: null }).word, "未记录");
  assert.equal(latestChangePresentation(null).word, "尚未读回");
});

test("the list adds the previous step's result under the current line only when there is one", () => {
  const delivery = { deliveryId: "d", taskRevisionId: "revision", technicalResult: "passed" as const, consumer: null, useRequired: true, observationResult: null, observationActorId: null, observationKind: null };
  assert.equal(previousResultText(item), null);
  assert.equal(previousResultText({ ...item, phase: "rework" }), "上次交付被退回");
  assert.equal(previousResultText({ ...item, delivery: { ...delivery, observationResult: "failed" } }), "上次验收没通过");
  assert.equal(previousResultText({ ...item, phase: "rework", delivery, consumerAnswer: "notUsed" }), "上次验收未采用");
  assert.equal(previousResultText({ ...item, delivery: { ...delivery, technicalResult: "failed" } }), "上次交付的技术检查没通过");
  assert.equal(previousResultText({ ...item, delivery }), null, "a delivery waiting for acceptance: the current line already says it");
  assert.equal(previousResultText({ ...item, taskState: "done", delivery: { ...delivery, observationResult: "used" } }), null);
});

test("a scheduled task is said by its clock, without the zone's name", () => {
  const base = { executeAtUtc: "2026-12-07T17:28:00.000Z", nextAtUtc: "2026-12-08T00:00:00.000Z", timezone: "Asia/Shanghai", repeat: "daily" as const, seriesState: "active" as const };
  assert.equal(scheduledShort(base), "定时，每天 08:00", "a daily series by its clock as it stands now");
  assert.equal(scheduledShort({ ...base, nextAtUtc: null }), "定时，每天 01:28");
  assert.equal(scheduledShort({ ...base, repeat: "none", nextAtUtc: null }), "定时，12-08 01:28");
  assert.equal(scheduledShort({ ...base, seriesState: "stopped" }), "定时，每天 08:00，已停");
  assert.doesNotMatch(scheduledShort(base), /上海|Asia/);
});
