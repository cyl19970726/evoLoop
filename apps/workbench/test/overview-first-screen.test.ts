// The words and rules of the lower blocks of 今天 (src/features/overview/overviewFirstScreen.ts): who is stalled, the one organisation line, the result
// words, and which document is the latest 复盘. The kinds of 等你处理的 and the briefs are in today-presentation.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { daysSince, feedbackCandidates, latestFeedbackAt, latestReview, longestStall, organisationText, outcomeWho, stalledTasks } from "../src/features/overview/overviewFirstScreen.ts";

import { milestoneReviewInitiator } from "../src/features/overview/dailyReport.ts";

const now = Date.parse("2026-11-23T08:00:00Z");
const ago = (days: number) => new Date(now - days * 86_400_000 - 1000).toISOString();
const row = (taskId: string, phase: string, changed: string, extra: Partial<LeaderWorkTask> = {}) =>
  ({ taskId, title: `任务 ${taskId}`, phase, taskState: "in_progress", nextAction: "", responsible: { kind: "role", id: null, label: "开发" }, dates: { businessChangedAt: changed },
    delivery: null, queueHold: null, pendingImpactCount: 0, dependencies: [], ...extra }) as unknown as LeaderWorkTask;

test("a blocked or rework task with three days without progress is stalled; younger ones, other phases and closed tasks are not", () => {
  const rows = [row("old", "blocked", ago(4)), row("edge", "rework", ago(3)), row("young", "blocked", ago(1)), row("fine", "running", ago(9)),
    row("closed", "blocked", ago(9), { taskState: "done" } as Partial<LeaderWorkTask>), row("undated", "blocked", "not a date")];
  assert.deepEqual(stalledTasks(rows, now).map(task => [task.taskId, task.days]), [["old", 4], ["edge", 3]], "the longest first; 3 days counts");
  assert.equal(longestStall(rows, now), 4, "the longest wait counts every blocked or rework task, not only the escalated");
  assert.equal(longestStall([row("a", "running", ago(5))], now), null);
});

test("the latest progress, not the last change of the record, is when a task stopped moving", () => {
  const moved = row("moved", "blocked", ago(10), { latestProgress: { changedAt: ago(1) } } as Partial<LeaderWorkTask>);
  assert.deepEqual(stalledTasks([moved], now), [], "progress yesterday: not stalled");
});

test("days since a time are whole days, never negative, and unknown when the time is missing", () => {
  assert.equal(daysSince(ago(2), now), 2);
  assert.equal(daysSince(new Date(now + 5000).toISOString(), now), 0);
  assert.equal(daysSince(null, now), null);
  assert.equal(daysSince("x", now), null);
});

test("the organisation line uses the index counts, names the longest wait only when something is blocked, and says unreadable when there are no counts", () => {
  assert.equal(organisationText({ running: 3, rework: 1, awaiting_acceptance: 2, blocked: 1 }, 13), "组织自己在处理：运行中 3 · 待返工 1 · 待验收 2 · 受阻 1（最久 13 天）");
  assert.equal(organisationText({ running: 3 }, null), "组织自己在处理：运行中 3 · 待返工 0 · 待验收 0 · 受阻 0");
  assert.equal(organisationText({ running: 1, blocked: 0, rework: 0 }, 8), "组织自己在处理：运行中 1 · 待返工 0 · 待验收 0 · 受阻 0", "no blocked or rework task: no longest wait");
  assert.equal(organisationText(undefined, null), "组织自己在处理：这一项读不到");
});

test("a use result names whose and what", () => {
  assert.equal(outcomeWho("human", "zhang", "used"), "真人 zhang 已使用");
  assert.equal(outcomeWho("agent", "acceptance-agent", "failed"), "智能体 acceptance-agent 使用失败");
  assert.equal(outcomeWho("agent", "a", "notUsed"), "智能体 a 未使用");
  assert.equal(outcomeWho("agent", "a", "something-new"), "智能体 a 结果未读到", "a result this page does not know is said as unread, never as a use");
});

test("the latest 复盘 is the one that observed to the latest day, else the one changed last", () => {
  const doc = (id: string, updatedAt: string, observedTo?: string) => ({ id, updatedAt, organizationReview: observedTo ? { observedTo } : null });
  assert.equal(latestReview([doc("a", "2026-11-01"), doc("b", "2026-11-10", "2026-11-09"), doc("c", "2026-11-20", "2026-11-05")])?.id, "b");
  assert.equal(latestReview([doc("a", "2026-11-01"), doc("b", "2026-11-03")])?.id, "b");
  assert.equal(latestReview([]), null);
});

test("the latest use feedback is read from the work index's own timeline, newest first; a task without one sorts last and is never given a time", () => {
  const timed = (taskId: string, ...times: string[]) => ({ taskId, timing: { rounds: [{ intervals: [
    { stage: "running", startedAt: "2026-11-30T00:00:00Z", source: { kind: "run", id: "r" } },
    ...times.map(startedAt => ({ stage: "awaiting_acceptance", startedAt, source: { kind: "observation", id: startedAt } }))] }] } }) as unknown as LeaderWorkTask;
  const old = timed("a", "2026-11-01T00:00:00Z"), fresh = timed("b", "2026-11-02T00:00:00Z", "2026-11-20T00:00:00Z"), none = timed("c");
  assert.equal(latestFeedbackAt(fresh), "2026-11-20T00:00:00Z", "the latest observation interval, not a run or the record's time");
  assert.equal(latestFeedbackAt(none), null);
  assert.deepEqual(feedbackCandidates([none, old, fresh]).map(task => task.taskId), ["b", "a", "c"]);
});


test("a completed milestone keeps the explicit current initiator across normal phrasings", () => {
  const stage = {
    id: "milestone", goalId: "goal", shortName: "回看评估", state: "active", status: "overdue_awaiting_review",
    statusLabel: "已到期待回看", checkMethod: null, dueOn: null, ladderKeys: [], inMainTable: true, latestReview: null,
    tasks: { total: 2, closed: 2, inProgress: 0, blocked: 0, notStarted: 0 },
  } satisfies Parameters<typeof milestoneReviewInitiator>[0];

  for (const checkMethod of [
    "本次回看由需求会话发起。",
    "需求会话负责发起本次回看。",
    "回看安排：由需求会话牵头启动本轮回看。",
    "此次回看，需求会话负责发起。",
    "本轮回看由需求会话负责发起。需求会话发起本次回看。",
  ]) assert.equal(milestoneReviewInitiator({ ...stage, checkMethod }), "需求会话", checkMethod);

  for (const checkMethod of [
    null,
    "历史记录：上次是需求会话核对样本并登记结果。本次尚未明确由谁发起。",
    "上次由需求会话负责发起本次回看。",
    "本次回看由需求会话或分工会话发起。",
    "本次回看由谁发起？",
    "需求会话不负责发起本次回看。",
    "需求会话可以负责发起本次回看。",
    "本次回看可能由需求会话发起。",
    "样本：需求会话负责发起本次回看。",
    "分工会话负责发起本次回看。本次回看由需求会话发起。",
  ]) assert.equal(milestoneReviewInitiator({ ...stage, checkMethod }), null, checkMethod ?? "no assignment");

  const assigned = { ...stage, checkMethod: "需求会话负责发起本次回看。" };
  assert.equal(milestoneReviewInitiator({ ...assigned, tasks: { ...stage.tasks, closed: 1 } }), null);
  assert.equal(milestoneReviewInitiator({ ...assigned, latestReview: { id: "review", adopted: "已达成", rejected: "无", gap: "无", nextChoice: "stop", createdAt: ago(0) } }), null);
});
