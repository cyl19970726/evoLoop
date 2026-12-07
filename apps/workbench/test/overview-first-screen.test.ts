// The words and rules of the lower blocks of 今天 (src/features/overview/overviewFirstScreen.ts): who is stalled, the one organisation line, the result
// words, and which document is the latest 复盘. The kinds of 等你处理的 and the briefs are in today-presentation.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { stageStatusLabel } from "@evoloop/contracts/stage-projection";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { daysSince, feedbackCandidates, latestFeedbackAt, latestReview, longestStall, organisationText, outcomeWho, stalledTasks } from "../src/features/overview/overviewFirstScreen.ts";

import { reportSourceText, reportText, reviewInitiationSentence } from "../src/features/overview/dailyReport.ts";

test("review ownership quotes a unique current initiation declaration from the recorded method", () => {
  for (const sentence of ["本次回看由需求会话发起。", "需求会话负责发起本次回看。", "需求会话是本次回看的发起人。",
    "本轮回看由 release-ready 小组牵头启动。", "本次回看由  需求会话 发起。"]) {
    assert.equal(reviewInitiationSentence(`谁查：需求会话核对证据。${sentence}项目负责人决定，执行会话登记。样本：过去的评估。`), sentence);
  }
  assert.equal(reviewInitiationSentence("本次回看由需求会话发起。需求会话负责发起本次回看。"), "本次回看由需求会话发起。");
  for (const method of [null, "谁查：需求会话。项目负责人判断，由需求会话登记。",
    "上轮回看由需求会话发起。", "建议需求会话负责发起本次回看。", "本次回看由需求会话发起？",
    "本次回看由需求会话不发起。", "本次回看由待登记身份发起。", "本次回看由谁发起。",
    "历史记录：\n本次回看由需求会话发起。",
    "存档原句：“旧记录。本次回看由需求会话发起。”", "> 本次回看由需求会话发起。",
    "样本：旧记录。本次回看由需求会话发起。", "本次回看由需求会话发起。本次回看由项目负责人发起。",
    "本次回看由 12fe8561-5110-4210-8612-88e63d009dac 发起。"]) {
    assert.equal(reviewInitiationSentence(method), null, method ?? "empty");
  }
});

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


test("daily report source text retains review wording and line breaks while omitting identifiers", () => {
  const method = "需求会话是本次回看的发起人。\n已核对 2026-12-10 的纪录。";
  assert.equal(reportSourceText(method), method);
  assert.equal(reportSourceText(`${method}\n${"a".repeat(64)} stage_overdue 70000001-0000-4000-8000-000000000001`), method);
  assert.equal(reportSourceText(null), "");
});

test("daily report presents each milestone status and existing work status in reader-facing words", () => {
  for (const [state, label] of Object.entries(stageStatusLabel)) {
    assert.equal(reportSourceText(`记录状态：${state}。`), `记录状态：${label}。`, state);
  }
  assert.equal(reportSourceText("记录阶段：awaiting_prerequisite。\n验收者已签 used。"), "记录阶段：等前置。\n验收者已签 已使用。");
  assert.equal(reportSourceText("already 标记未动；CheckState 状态待核对。"), "already 标记未动；CheckState 状态待核对。");
});

test("daily report translates named status and observation fields and keeps names and prose intact", () => {
  const source = [
    "本次回看由 release-ready 小组发起；需求会话负责登记。记录状态：overdue_awaiting_review。",
    "The requirements session used to initiate this review. Leader now starts it, and requirements records the result.",
    "上轮验收观察：failed。本次回看由需求会话发起。",
    "任务状态：awaiting_delivery；验收结果：used。",
    "观察结果：notUsed。Status: ready. Review result: failed.",
    "记录状态为 in_progress。验收结果：`failed`。",
    "状态：ready-for-review。验收结果：used to compare the two plans.",
  ].join("\n");
  assert.equal(reportSourceText(source), [
    "本次回看由 release-ready 小组发起；需求会话负责登记。记录状态：已到期待回看。",
    "The requirements session used to initiate this review. Leader now starts it, and requirements records the result.",
    "上轮验收观察：使用失败。本次回看由需求会话发起。",
    "任务状态：待交付；验收结果：已使用。",
    "观察结果：未使用。Status: 可开始. Review result: 使用失败.",
    "记录状态为 进行中。验收结果：使用失败。",
    "状态：ready-for-review。验收结果：used to compare the two plans.",
  ].join("\n"));
  assert.equal(reportText("Ready and ready both name release-ready; the team used to review it."), "Ready and ready both name release-ready; the team used to review it.");
  assert.equal(reportSourceText("发起方为 awaiting_review-team；状态：constructor。"), "发起方为 awaiting_review-team；状态：constructor。");
});

test("daily report reads explicit results regardless of the subject or time qualifier", () => {
  const result = "，由 release-ready 小组汇总证据。";
  const fields = [
    "本轮验收结果为 ",
    "本轮的验收结果为 ",
    "需求会话登记的使用观察结果是 ",
    "当时记录的验收的结果：",
    "For the prior review the observation result is ",
  ];
  for (const field of fields) {
    assert.equal(reportSourceText(field + "failed" + result), field + "使用失败" + result);
  }
  assert.equal(reportSourceText("任务的当前状态是 awaiting_delivery。上次验收的结果为 used。"),
    "任务的当前状态是 待交付。上次验收的结果为 已使用。");
  assert.equal(reportSourceText("核对人记录的验收结果为「failed」。"), "核对人记录的验收结果为「使用失败」。");
  const prose = "The release-ready team was ready. The requirements session used to do this.\n常用名称 release-验收结果：failed。\n上轮的验收结果是「failed。";
  assert.equal(reportSourceText(prose), prose);
});
