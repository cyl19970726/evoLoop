import { installNameFixture } from "./helpers/member-names.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { DailyWork } from "../src/features/overview/dailyReport.ts";
import { todayReaderText } from "../src/features/overview/todayPresentation.ts";
import { advanceGroup, groupAdvance } from "../src/shared/taskGroups.ts";
import type { ReportTaskFacts } from "../src/shared/taskFacts.ts";
import { completedInLastDay, originKind, firstReportSentence, inLastDay, returnedObservations, splitAdvice, suggestedAnswer, stalledSince, todayWorkGroups } from "../src/features/overview/todayWork.ts";

const now = Date.parse("2026-12-08T00:01:00+08:00");
const hour = 3_600_000;
const iso = (at: number) => new Date(at).toISOString();

test("Today renders the observed internal names and references while preserving ordinary identifiers", () => {
  for (const [source, displayed] of [
    ["每日复盘：让 User 实际用一遍当天的成果", "每日复盘：让独立体验实际用一遍当天的成果"],
    ["Leader 每日排程对账", "统筹每日排程对账"],
    ["#699 发布后核验：长时间卡住告警、解除与去重", "发布后核验：长时间卡住告警、解除与去重"],
    ["Codex 会话 01a2664c 第 34792 行的说法", "会话记录的说法"],
    ["流程检查发现 PR merge 不进去。", "流程检查发现合并请求无法合入。"],
    ["核对 PR #699，保留 5 项 CI 结果。", "核对合并请求，保留 5 项自动检查结果。"],
    ["原消息丢失（#695 补登记）", "原消息丢失（补登记）"],
    ["DEC-068、HTTP 409、迁移 135–138、12 月 17 日、第 2 行", "DEC-068、HTTP 409、迁移 135–138、12 月 17 日、第 2 行"],
    ["比较 Leader 总览、UserProfile、Skill.md 和 api/Task", "比较 Leader 总览、UserProfile、Skill.md 和 api/Task"],
  ] as const) assert.equal(todayReaderText(source), displayed);
});

test("the rolling window keeps yesterday after midnight and excludes expired and future timestamps", () => {
  assert.equal(inLastDay("2026-12-07T23:59:00+08:00", now), true);
  assert.equal(inLastDay(iso(now - 24 * hour), now), false);
  assert.equal(inLastDay(iso(now + 1), now), false);
  const closed = { taskState: "done", timing: { publication: { source: "unknown", at: iso(now - 1) } },
    dates: { completedAt: iso(now - hour) } } as LeaderWorkTask;
  assert.deepEqual(completedInLastDay(closed, now), { label: "关闭", at: iso(now - hour) });
  const published = { ...closed, timing: { ...closed.timing, publication: { source: "explicit" as const, at: iso(now - 1) } } };
  assert.deepEqual(completedInLastDay(published, now), { label: "发布", at: iso(now - 1) });
});

test("a verified future wait stays out of today unless the current task was returned", () => {
  const item = (taskId: string, phase: LeaderWorkTask["phase"], taskState: LeaderWorkTask["taskState"] = "in_progress") =>
    ({ taskId, phase, taskState } as LeaderWorkTask);
  const future = { kind: "time", at: "2026-12-10T12:00:00+08:00" } as const;
  const rows: DailyWork[] = [
    { item: item("waiting", "awaiting_acceptance"), wait: future, verified: true },
    { item: item("returned", "rework"), wait: future, verified: true },
    { item: item("ready", "ready", "todo"), wait: null, verified: true },
    { item: item("working", "running"), wait: null, verified: true },
    { item: item("waiting-on-task", "blocked"), wait: { kind: "task", id: "another" }, verified: true },
    { item: { ...item("reviewed", "awaiting_acceptance"), reader: { kind: "followed", nextTask: { state: "done" } } } as LeaderWorkTask, wait: null, verified: true },
  ];
  const planned = new Map([["ready", { origin: { plannedAtUtc: "2026-12-08T12:00:00+08:00" } }]]);
  const summary = todayWorkGroups(rows, "2026-12-08", now, planned);
  assert.deepEqual(summary.advance.map(({ item }) => item.taskId), ["returned", "ready", "working", "waiting-on-task"]);
  // Handed to a follow-up Task with no time agreed: not today's work, and still on the page under 不用今天管的.
  assert.deepEqual(summary.later.map(({ item }) => item.taskId), ["waiting", "reviewed"]);
});

test("today places each open task once, including assignments and accepted deliveries", () => {
  const rows = ([
    ["assigned", "awaiting_assignment", "todo", false],
    ["release", "awaiting_release", "in_progress", true],
    ["close", "awaiting_close", "in_progress", true],
    ["ready", "ready", "in_progress", true],
    ["completed", "closed", "done", true],
    ["cancelled", "cancelled", "cancelled", true],
  ] as const).map(([taskId, phase, taskState, verified]) => ({
    item: { taskId, phase, taskState } as LeaderWorkTask, wait: null, verified,
  }));
  const { advance, later } = todayWorkGroups(rows, "2026-12-08", now);
  assert.deepEqual(advance.map(({ item }) => item.taskId), ["assigned", "release", "close", "ready"]);
  assert.equal(later.length, 0);
  assert.deepEqual(groupAdvance(advance).map(({ group, rows }) => [group, rows.map(({ item }) => item.taskId)]), [
    ["assignment", ["assigned"]], ["other", ["ready"]], ["closing", ["release", "close"]],
  ]);
});

test("returns use actual observations and do not count the same interval twice", t => {
  installNameFixture(t);
  const at = iso(now - hour);
  const acceptedReturn = { stage: "rework", startedAt: at, source: { kind: "observation", id: "o" } };
  const item = { timing: { current: acceptedReturn, rounds: [{ intervals: [acceptedReturn,
    { stage: "rework", startedAt: at, source: { kind: "run", id: "r" } }] }] } } as unknown as LeaderWorkTask;
  assert.deepEqual(returnedObservations(item), [{ id: "o", at }]);
  assert.equal(firstReportSentence("requirements 登记了这项任务。后一句。"), "需求登记了这项任务。");
});

test("a task must lack actual progress for more than twelve hours to be marked stalled", () => {
  const startedAt = iso(now - 13 * hour);
  const item = { latestRun: { runId: "current" }, timing: { current: { startedAt }, latestEffectiveProgress: null,
    executionActivity: { runId: "other", at: iso(now - hour) } } } as unknown as LeaderWorkTask;
  assert.equal(stalledSince(item, now), Date.parse(startedAt));
  assert.equal(stalledSince({ ...item, timing: { ...item.timing,
    executionActivity: { ...item.timing.executionActivity!, runId: "current" } } }, now), null);
});

test("a task's origin is a schedule, a person's request, or what a session found", () => {
  const facts = (evidence: string, more: Partial<ReportTaskFacts> = {}) =>
    ({ detail: { proposal: { evidence } }, origin: null, timing: null, author: null, ...more }) as unknown as ReportTaskFacts;
  const humans = (actor: string) => actor === "owner" || actor === "zhang";
  assert.equal(originKind(undefined, humans), "unread");
  assert.equal(originKind(facts("使用者 12-08 要求当晚改掉。"), humans), "owner");
  assert.equal(originKind(facts("值守时发布失败。", { author: "owner" }), humans), "owner");
  assert.equal(originKind(facts("值守时发布失败。", { author: "zhang" }), humans), "owner", "another person's request is still a person's");
  assert.equal(originKind(facts("requirements 值守时发布失败，使用者授权登记。", { author: "requirements" }), humans), "session");
  assert.equal(originKind(facts("使用者要求每天复盘。", { origin: { scheduleId: "s" } } as Partial<ReportTaskFacts>), humans), "schedule");
  assert.equal(originKind(facts("", { timing: { executeAtUtc: iso(now) } } as Partial<ReportTaskFacts>), humans), "schedule");
});

test("today's tasks are grouped by whose hands they are in, returned work first", () => {
  const work = (taskId: string, phase: string, sessionLine?: object) => ({ item: { taskId, phase, sessionLine } }) as unknown as DailyWork;
  assert.equal(advanceGroup(work("q", "unassigned", { sessionId: "s", state: "queued" }).item), "assignment");
  assert.deepEqual(groupAdvance([work("a", "unassigned"), work("b", "awaiting_acceptance"), work("c", "rework"), work("d", "unassigned"), work("e", "ready")])
    .map(({ group, rows }) => [group, rows.map(row => row.item.taskId)]),
  [["rework", ["c"]], ["acceptance", ["b"]], ["unassigned", ["a", "d"]], ["other", ["e"]]]);
});

test("a decision's advice is taken out of its facts, wherever the proposer wrote it", () => {
  assert.deepEqual(splitAdvice(["到期日 12-04，已过期 4 天", "评估文档出到第 10 版；建议：算达成"]),
    { facts: ["到期日 12-04，已过期 4 天", "评估文档出到第 10 版"], advice: "算达成" });
  assert.deepEqual(splitAdvice(["剩 3 项", "建议：改期到 12-10，和试行回看同一天收尾。"]), { facts: ["剩 3 项"], advice: "改期到 12-10，和试行回看同一天收尾" });
  assert.deepEqual(splitAdvice(["没有人提过建议书", "只有一份草稿"]), { facts: ["没有人提过建议书", "只有一份草稿"], advice: null });
});


test("quick answers send the original option; unclear suggestions leave the choice to the reader", () => {
  assert.equal(suggestedAnswer("改期到 12–10，和试行回看同一天收尾", ["按现状收尾", "改期到 12-10"]), "改期到 12-10");
  assert.equal(suggestedAnswer("考虑是否继续", ["继续", "结束"]), null);
  assert.equal(suggestedAnswer("等一会", []), "等一会");
  assert.equal(suggestedAnswer(null, ["同意"]), null);
  assert.equal(suggestedAnswer("A–B", ["A-B", "A—B"]), null);
});

test("待你回看: every active milestone waiting for the look-back, the current goal's first, each opening the goal page's look-back", async () => {
  const { reviewCards } = await import("../src/features/overview/todayWork.ts");
  type Row = Parameters<typeof reviewCards>[0][number];
  const row = (id: string, goalId: string, extra: Partial<Row> & { stage?: Partial<Row["stage"]> } = {}): Row => ({
    name: `里程碑 ${id}`, group: "review", shortStatus: "等你回看", late: 0, allClosed: true, successors: [], awaitingReview: true, ...extra,
    stage: { id, goalId, state: "active", latestReview: null, checkMethod: null, tasks: { total: 2, closed: 2 }, ...extra.stage },
  } as unknown as Row);
  const cards = reviewCards([
    row("a", "other", { late: 5, shortStatus: "过期 5 天，等你回看" }),
    row("b", "current"),
    row("c", "current", { group: "working" }),
    row("d", "current", { stage: { state: "proposed" } as never }),
    row("e", "current", { stage: { checkMethod: "谁查：需求会话核对证据。本次回看由需求会话发起。" } as never }),
    row("f", "current", { successors: [{ id: "t", title: "补齐样本" }] }),
  ], "/p/x/journey", "current", id => id === "other" ? "旧目标" : null);
  assert.deepEqual(cards.map(card => card.id), ["b", "e", "f", "a"], "working and proposed milestones are not waiting; the current goal first");
  assert.equal(cards[0]!.to, "/p/x/journey?stage=b&action=review");
  assert.equal(cards[0]!.status, "", "a status that only repeats the group's title is left out");
  assert.equal(cards[0]!.why, "名下的任务都做完了。");
  assert.equal(cards[1]!.why, "名下的任务都做完了。说好由需求会话先发起回看。");
  assert.equal(cards[2]!.why, "名下的任务都做完了。接手的后续任务还没做完：补齐样本。");
  assert.deepEqual([cards[3]!.status, cards[3]!.goal, cards[3]!.why], ["过期 5 天，等你回看", "旧目标", ""]);
});

test("the opening sentence names the look-backs of other goals, so its count agrees with 待你回看; rows under one other goal share one line", async () => {
  const { otherGoalReviews, reviewGroups } = await import("../src/features/overview/todayWork.ts");
  const own = { goal: null, current: true }, old = { goal: "第一批任务做完", current: false };
  assert.equal(otherGoalReviews([own]), "");
  assert.equal(otherGoalReviews([own, old, old, old, old]), "；另有 4 个属于目标「第一批任务做完」");
  assert.equal(otherGoalReviews([own, old, { goal: "别的", current: false }]), "；另有 2 个属于别的目标");
  assert.equal(otherGoalReviews([own, { goal: null, current: false }]), "；另有 1 个属于别的目标", "a goal whose name was not read is not called the current one");
  assert.deepEqual(reviewGroups([own, old, old]).map(group => [group.goal, group.rows.length]), [[null, 1], ["第一批任务做完", 2]]);
});

test("a row under 验收过了，等发布或关闭 says a failed delivery the consumer signed used, and the follow-up's reason; other rows say nothing", async () => {
  const { closingNote } = await import("../src/features/overview/todayWork.ts");
  const task = (phase: LeaderWorkTask["phase"], technicalResult: "passed" | "failed", revision = "r1") =>
    ({ taskId: "t", currentRevisionId: "r1", phase, delivery: { taskRevisionId: revision, technicalResult } } as unknown as LeaderWorkTask);
  const followUp = (taskRevisionId: string, reason: string) => ({ taskId: "t", taskRevisionId, reason } as NonNullable<DailyWork["followUp"]>);
  assert.deepEqual(closingNote(task("awaiting_close", "failed"), followUp("r1", "晨检晚开 32 小时。发布请求仍开放。")),
    { failedThenUsed: true, reason: "晨检晚开 32 小时。" });
  assert.deepEqual(closingNote(task("awaiting_release", "failed"), null), { failedThenUsed: true, reason: null });
  assert.deepEqual(closingNote(task("awaiting_close", "passed"), followUp("r1", "等统筹关闭。")), { failedThenUsed: false, reason: "等统筹关闭。" });
  assert.equal(closingNote(task("awaiting_close", "passed"), followUp("r0", "旧修订的跟进")), null, "a follow-up of an older revision is not this task's");
  assert.equal(closingNote(task("awaiting_close", "failed", "r0"), null), null, "a failed delivery of an older revision is not the current one");
  assert.equal(closingNote(task("rework", "failed"), followUp("r1", "x")), null, "rework says its own reason");
  assert.equal(closingNote(task("awaiting_acceptance", "passed"), followUp("r1", "x")), null);
});
