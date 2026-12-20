import assert from "node:assert/strict";
import test from "node:test";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import {
  latestChangePresentation, latestProgressPresentation, progressEventName, taskGoal, taskMethodCaption, taskTimestamp, taskType,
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

test("最近一次变化 uses the latest registered milestone and hides internal activity", () => {
  const timing = (stage: string, source: { kind: string; id: string } | null = null) => ({
    createdAt: stamp, publication: { at: null, source: "unknown" as const }, rounds: [], latestEffectiveProgress: null, executionActivity: null, observedAt: stamp,
    current: { stage, startedAt: "2026-12-07T20:04:00.000Z", endedAt: null, source, waitingFor: { kind: "role" as const, id: "role" }, elapsedMs: 1000 },
  }) as unknown as LeaderWorkTask["timing"];
  const local = (iso: string) => { const d = new Date(iso); const pad = (n: number) => String(n).padStart(2, "0"); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const later = Date.parse("2026-12-20T00:00:00.000Z");
  const registered = { ...item, latestProgress: null };
  assert.deepEqual(latestChangePresentation({ ...registered, timing: timing("unassigned") }, later), { time: local("2026-12-07T20:04:00.000Z"), fullTime: "2026-12-07T20:04:00.000Z", word: "登记" });
  // The same day as the reader's today is said as 今天 says it.
  const sameDay = new Date("2026-12-07T20:04:00.000Z").getTime() + 60_000;
  assert.match(latestChangePresentation({ ...registered, timing: timing("unassigned") }, sameDay).time, /^今天 \d{2}:\d{2}$/);
  assert.equal(latestChangePresentation({ ...registered, timing: timing("awaiting_acceptance") }).word, "交付");
  assert.equal(latestChangePresentation({ ...registered, timing: timing("rework", { kind: "observation", id: "o" }) }).word, "验收退回");
  assert.equal(latestChangePresentation({ ...registered, timing: timing("rework", { kind: "run", id: "r" }) }).word, "登记", "a run that ended without delivering is not a new rejection");
  const recorded = timing("awaiting_acceptance", { kind: "observation", id: "o" })!;
  assert.equal(latestChangePresentation({ ...registered, timing: recorded }).word, "验收通过");
  const unchecked = { ...registered, phase: "awaiting_acceptance" as const, delivery: { ...registered.delivery!, observationResult: "notUsed" as const } };
  assert.equal(latestChangePresentation({ ...unchecked, timing: recorded }).word, "登记", "not checked yet: neither passed nor sent back");
  assert.equal(latestChangePresentation({ ...registered, timing: timing("rework", { kind: "delivery", id: "d" }) }).word, "交付", "technical failure is a delivery, not a consumer return");
  assert.equal(latestChangePresentation({ ...registered, timing: timing("awaiting_delivery", { kind: "submission", id: "s" }) }).word, "登记");
  assert.equal(latestChangePresentation({ ...registered, timing: timing("awaiting_ack", { kind: "assignment", id: "a" }) }).word, "分派");
  assert.equal(latestChangePresentation({ ...registered, timing: timing("running"), assignment: { state: "accepted" } as LeaderWorkTask["assignment"] }).word, "登记");
  assert.equal(latestChangePresentation({ ...registered, timing: timing("closed") }).word, "关闭");
  const returned = timing("rework", { kind: "observation", id: "o" })!.current;
  const afterRun = timing("rework", { kind: "run", id: "r" })!;
  afterRun.current.startedAt = "2026-12-08T04:00:00.000Z";
  afterRun.rounds = [{ number: 1, startedAt: returned.startedAt, endedAt: null, elapsedMs: null, intervals: [returned] }];
  assert.deepEqual(latestChangePresentation({ ...registered, timing: afterRun }, later), {
    time: local(returned.startedAt!), fullTime: returned.startedAt, word: "验收退回",
  });
  // A stage that says nothing: use the latest recorded milestone.
  assert.equal(latestChangePresentation({ ...item, timing: timing("unknown"), dates: { ...item.dates, createdAt: "2026-10-30T00:00:00Z" } }).word, "交付");
  assert.equal(latestChangePresentation({ ...item, latestProgress: { ...item.latestProgress!, changedAt: "2026-12-09T09:00:00Z" } }).word, "交付");
  assert.equal(latestChangePresentation({ ...item, dates: { ...item.dates, createdAt: "" }, latestProgress: null }).word, "未记录");
  assert.equal(latestChangePresentation(null).word, "尚未读回");
});

test("a scheduled task is said by its clock, without the zone's name", () => {
  const base = { executeAtUtc: "2026-12-07T17:28:00.000Z", nextAtUtc: "2026-12-08T00:00:00.000Z", timezone: "Asia/Shanghai", repeat: "daily" as const, seriesState: "active" as const };
  assert.equal(scheduledShort(base), "定时，每天 08:00", "a daily series by its clock as it stands now");
  assert.equal(scheduledShort({ ...base, nextAtUtc: null }), "定时，每天 01:28");
  assert.equal(scheduledShort({ ...base, repeat: "none", nextAtUtc: null }), "定时，12-08 01:28");
  assert.equal(scheduledShort({ ...base, seriesState: "stopped" }), "定时，每天 08:00，已停");
  assert.doesNotMatch(scheduledShort(base), /上海|Asia/);
});
