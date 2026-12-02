// The agent page's header and right column in figures (docs/frontend/pages/sessions.md 页头、右栏): the step a Task is on,
// what kind of thing a delivery is, today's use against the project's daily limit, the agent's own seven days and a trial
// as a span of time. A reading that is missing stays missing (null, said in words), never 0 and never a made-up bar.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UsageBudget, UsageDay } from "@evoloop/contracts";
import type { SessionResult } from "@evoloop/contracts/session-observation";
import { layerCaption, recentResults, resultKind, resultUse, trialElapsed, trialLine } from "../src/features/sessions/agentPanelPresentation.ts";
import { taskStepOf, taskSteps } from "../src/shared/taskSteps.ts";
import { contextPercent, projectLimitShare, recordedToday, tokenFigure, weekColumns } from "../src/features/sessions/usagePresentation.ts";

test("a Task's phase places it on 承接 → 进行 → 交付 → 验收; an unread phase lights no step and a cancelled one has no bar", () => {
  assert.deepEqual(taskSteps.map(step => step.label), ["承接", "进行", "交付", "验收"]);
  assert.deepEqual(taskStepOf("awaiting_assignment"), { kind: "at", current: 0 });
  assert.deepEqual(taskStepOf("running"), { kind: "at", current: 1 });
  assert.deepEqual(taskStepOf("rework"), { kind: "at", current: 1 }, "rework is back in progress");
  assert.deepEqual(taskStepOf("awaiting_delivery"), { kind: "at", current: 2 });
  assert.deepEqual(taskStepOf("awaiting_acceptance"), { kind: "at", current: 3 });
  assert.deepEqual(taskStepOf("awaiting_close"), { kind: "at", current: 4 }, "signed used: all four done");
  assert.deepEqual(taskStepOf("closed"), { kind: "at", current: 4 });
  for (const phase of [null, undefined, "unknown" as const]) assert.deepEqual(taskStepOf(phase), { kind: "unread" });
  assert.deepEqual(taskStepOf("cancelled"), { kind: "none" });
  assert.deepEqual([layerCaption.business, layerCaption.system, layerCaption.unclassified], ["业务层的智能体", "系统层的智能体", "待归类的智能体"]);
});

const result = (id: string, artifactRef: string, submittedAt: string, use: string | null = null): SessionResult => ({
  deliveryId: id, taskId: `t-${id}`, taskTitle: `任务 ${id}`, technicalResult: "passed", artifactRef, artifactRevision: "r", contentHash: "c".repeat(64), submittedAt,
  latestUse: use ? { result: use, observer: "o", observerKind: "actor", createdAt: submittedAt, source: {} as never } : null, source: {} as never });

test("a delivery's kind comes from its reference, and its use state is what was recorded or that nothing was", () => {
  const fallback = { kind: "fallback" as const };
  assert.equal(resultKind("https://github.com/o/r/pull/12", fallback).label, "合并请求");
  // The other hosts' review addresses are 合并请求 too (B18): GitLab, Bitbucket, Gitee and the ones that write /pr/N.
  for (const ref of ["https://gitlab.com/o/r/-/merge_requests/7", "https://bitbucket.org/o/r/pull-requests/3", "https://gitee.com/o/r/pulls/5",
    "https://git.example.com/o/r/pr/9", "https://git.example.com/o/r/pr/9/files", "pr:42", "mr:7"]) assert.equal(resultKind(ref, fallback).label, "合并请求", ref);
  // A path that only contains the words is not one: /pr/ must be followed by its number, and a number must end the segment.
  assert.equal(resultKind("https://example.com/pr/notes", fallback).label, "其他成果");
  assert.equal(resultKind("https://example.com/pull/12abc", fallback).label, "其他成果");
  assert.equal(resultKind("git:evoloop/workbench", fallback).label, "代码修订");
  assert.equal(resultKind("/p/x/documents/a?revision=b", { kind: "document" }).label, "文档");
  assert.equal(resultKind("https://example.com/notes/plan.md", fallback).label, "文档");
  assert.equal(resultKind("https://example.com/shot.png", fallback).label, "图片");
  assert.deepEqual(resultKind("https://example.com/thing", fallback), { label: "其他成果", icon: "box", tone: "sky" });
  assert.deepEqual(resultUse(result("a", "x", "2026-11-10")), { text: "没有使用记录", failed: false });
  assert.deepEqual(resultUse(result("a", "x", "2026-11-10", "failed")), { text: "使用失败", failed: true });
  assert.deepEqual(resultUse(result("a", "x", "2026-11-10", "used")), { text: "已使用", failed: false });
  assert.deepEqual(resultUse(result("a", "x", "2026-11-10", "odd")), { text: "使用待核对", failed: false });
  const ordered = recentResults([result("a", "x", "2026-11-08"), result("c", "x", "2026-11-10"), result("b", "x", "2026-11-10"), result("d", "x", "2026-11-01")]);
  assert.deepEqual(ordered.map(item => item.deliveryId), ["c", "b", "a"], "the latest three, newest first");
});

const day = (d: string, inputTokens: number): UsageDay => ({ day: d, inputTokens, outputTokens: 0, cachedInputTokens: 0, costUsd: null, costReported: false, costScope: "all_turns" });
const budget = (over: Partial<UsageBudget>): UsageBudget => ({ configured: true, state: "ok", limitKind: "input_tokens", limit: 1_500_000, used: 500_000, ratio: 0.33,
  warningRatio: 0.8, pauseOrdinaryTurns: false, costComplete: true, reason: null, ...over });

test("today's use is a figure in 万, and its meter is this agent's share of the project's daily limit, or none with the reason", () => {
  assert.deepEqual(tokenFigure(182_400), { figure: "18.2", unit: "万 token" });
  assert.deepEqual(tokenFigure(9_200), { figure: "9200", unit: "token" });
  assert.deepEqual(tokenFigure(231_390_851_234), { figure: "2313.9", unit: "亿 token" });
  assert.deepEqual(projectLimitShare(182_400, budget({})), { percent: 12.16, caption: "输入占项目日上限 150 万的 12%" });
  assert.equal(projectLimitShare(1_000, budget({})).caption, "输入占项目日上限 150 万的不到 1%", "a sliver is not rounded to 0");
  assert.deepEqual(projectLimitShare(182_400, budget({ configured: false, limitKind: null, limit: null })), { percent: null, caption: "项目没有设每日上限，只记录用量" });
  assert.deepEqual(projectLimitShare(182_400, budget({ limitKind: "cost_usd", limit: 20 })), { percent: null, caption: "项目每日上限按费用计，不能折成 token 比" });
  assert.deepEqual(projectLimitShare(182_400, budget({ limit: null })), { percent: null, caption: "项目每日上限没有读到" });
  assert.deepEqual(projectLimitShare(null, budget({})), { percent: null, caption: "项目日上限 150 万" }, "no reading today: no meter, no 0%");
  // Today counts only with a ledger row for it; the zeros the service fills in are not a recorded 0.
  const today = day("2026-11-10", 0);
  assert.equal(recordedToday({ recorded: true, today, days: [day("2026-11-09", 5)] }), false);
  assert.equal(recordedToday({ recorded: true, today, days: [today] }), true);
  assert.equal(recordedToday(null), false);
});

test("the agent's seven days end today, oldest first; a day the service lists no row for is null, a recorded 0 stays 0", () => {
  const columns = weekColumns([day("2026-11-10", 182_400), day("2026-11-07", 0), day("2026-11-01", 9)], "2026-11-10");
  assert.deepEqual(columns.map(column => column.day), ["2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09", "2026-11-10"]);
  assert.deepEqual(columns.map(column => column.value), [null, null, null, 0, null, null, 18.24]);
  assert.deepEqual(weekColumns([day("2026-11-10", 1)], null), [], "no usable today: no columns rather than guessed ones");
});

test("context is a percentage of the hand-off threshold, unclamped; no threshold or no size is no reading", () => {
  const context = (over: object) => ({ configured: true, state: "ok", inputTokens: 96_000, limit: 200_000, ratio: 0.48, warningRatio: 0.8, pauseOrdinaryTurns: true, observedAt: null, reason: null, ...over }) as never;
  assert.equal(contextPercent(context({})), 48);
  assert.equal(contextPercent(context({ inputTokens: 212_000, ratio: 1.06 })), 106);
  assert.equal(contextPercent(context({ configured: false })), null);
  assert.equal(contextPercent(context({ state: "unknown" })), null);
  assert.equal(contextPercent(context({ inputTokens: null })), null);
  assert.equal(contextPercent(null), null);
});

test("a trial's span: how far it has come before the review date, and the words for how far that date is", () => {
  const now = Date.parse("2026-11-10T03:00:00Z");
  const role = { trialStartedAtUtc: "2026-11-01T03:00:00Z", reviewAtUtc: "2026-11-15T03:00:00Z" };
  assert.equal(Math.round(trialElapsed(role, now)!), 64);
  assert.equal(trialElapsed({ ...role, trialStartedAtUtc: null }, now), null, "no recorded start: no bar");
  assert.equal(trialElapsed({ ...role, reviewAtUtc: "2026-10-01T00:00:00Z" }, now), null);
  assert.deepEqual(trialLine(role, now), { text: "还有 5 天到回看日", overdue: false });
  assert.deepEqual(trialLine({ reviewAtUtc: "2026-11-05T03:00:00Z" }, now), { text: "回看日已过 5 天", overdue: true });
  assert.deepEqual(trialLine({ reviewAtUtc: "2026-11-10T01:00:00Z" }, now), { text: "今天是回看日", overdue: false });
  assert.equal(trialLine({ reviewAtUtc: "not a date" }, now), null);
});
