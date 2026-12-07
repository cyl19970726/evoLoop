import assert from "node:assert/strict";
import { test } from "node:test";
import type { StageProjection, StageProjectionStage } from "@evoloop/contracts/stage-projection";
import { dueCell, groupTasks, isCurrent, isUnowned, stageLabel, overdueNote, stageName, stageRows, unownedLine } from "../src/features/stages/stagesPresentation.ts";
import { journeyMilestones } from "../src/features/stages/journeyMilestones.ts";
import { goalDeadlineDate } from "../src/features/workflow/journeyPresentation.ts";

const zero = { inProgress: 0, blocked: 0, notStarted: 0, closed: 0, total: 0 };
const stage = (id: string, extra: Partial<StageProjectionStage> = {}) => ({ id, shortName: null, dueOn: null, inMainTable: true, tasks: zero, ...extra }) as unknown as StageProjectionStage;
const projection = (stages: StageProjectionStage[], currentStageId: string | null) => ({ stages, currentStageId, today: "2026-12-03", timeZone: "Asia/Tashkent" }) as unknown as StageProjection;

test("a goal deadline must be a real date stated at the start of the outcome", () => {
  assert.equal(goalDeadlineDate("到 2028-02-29，完成试用"), "2028-02-29");
  assert.equal(goalDeadlineDate("截至 2026-02-29，完成试用"), undefined);
  assert.equal(goalDeadlineDate("完成试用：开始日期是 2026-02-28。"), undefined);
});

test("journey groups the real milestones and describes remaining work from the task counts", () => {
  const rows = [
    stage("achieved", { status: "achieved", state: "reviewed", inMainTable: false }),
    stage("overdue", { status: "overdue_awaiting_review", dueOn: "2026-12-02", tasks: { ...zero, notStarted: 2, closed: 1, total: 3 } }),
    stage("noWork", { status: "accepted_no_tasks", checkMethod: "可能还需要一份报告" }),
    stage("completed", { status: "in_progress", dueOn: "2026-12-09", state: "active", latestReview: null, tasks: { ...zero, closed: 5, total: 5 } }),
    stage("mixed", { status: "in_progress", dueOn: "2026-12-09", tasks: { ...zero, inProgress: 2, blocked: 1, notStarted: 1, total: 4 } }),
    stage("inconsistent", { status: "review_missing", state: "reviewed", tasks: { ...zero, total: 5 } }),
  ];
  const read = (current: string) => journeyMilestones(projection(rows, current), new Map());
  assert.deepEqual(read("overdue").map(row => [row.stage.id, row.group, row.gap, row.taskCount]), [
    ["mixed", "working", "4 项任务未关闭（2 项在做、1 项受阻、1 项未开始）", "0 / 4"],
    ["overdue", "review", "2 项任务未关闭（2 项未开始）", "1 / 3"],
    ["completed", "review", "任务都做完了，等回看结论", "5 / 5"],
    ["noWork", "other", "还差什么没有登记", "0 / 0"],
    ["inconsistent", "other", "还差什么没有登记", "未登记"],
    ["achieved", "achieved", "—", "0 / 0"],
  ]);
  assert.equal(read("overdue")[1]?.status, "过期 1 天，等你回看");
  assert.equal(read("overdue").some(row => row.current), false);
  assert.equal(read("completed").some(row => row.current), false);
  assert.equal(read("mixed")[0]?.current, true);
});
test("the due date is MM-DD with the whole date as its title, 未定 when none", () => {
  assert.deepEqual(dueCell("2026-12-02"), { text: "12-02", title: "2026-12-02" });
  assert.equal(dueCell(null).text, "未定");
});
test("only the stage the service names is current, however many are active", () => {
  const stages = ["a", "b", "c"].map(id => stage(id));
  const p = projection(stages, "b");
  assert.deepEqual(stages.filter(s => isCurrent(p, s)).map(s => s.id), ["b"]);
  assert.equal(stages.filter(s => isCurrent(projection(stages, null), s)).length, 0);
});
test("rows sort by due date, undated last; stages the service keeps out of the main table fold", () => {
  const p = projection([stage("late", { dueOn: "2026-12-16" }), stage("none"), stage("early", { dueOn: "2026-12-02" }), stage("old", { inMainTable: false })], null);
  const rows = stageRows(p);
  assert.deepEqual(rows.main.map(s => s.id), ["early", "late", "none"]);
  assert.deepEqual(rows.folded.map(s => s.id), ["old"]);
});
test("a stage is named by its short name, else the first line of its text, else its id", () => {
  assert.equal(stageName(stage("12345678-x", { shortName: "团队试用" }), "ignored"), "团队试用");
  assert.equal(stageName(stage("12345678-x"), "\n  第一行\n第二行"), "第一行");
  assert.ok(stageName(stage("12345678-x")).includes("12345678"));
});
test("the overdue note names the time zone and the day it counted", () => {
  assert.equal(overdueNote(projection([], null)), "按 Asia/Tashkent 的 2026-12-03 算");
});
test("the unassigned line never says zero when there are some, and says when the read was partial", () => {
  assert.equal(unownedLine(3, { items: 10, complete: true }), "3 项未关闭任务未归属里程碑");
  assert.match(unownedLine(3, { items: 10, complete: false }), /已读 10 项，未读全/);
  assert.equal(unownedLine(0, null), "没有未归属里程碑的未关闭任务");
});
test("tasks group as 进行/卡住/未开始/已关闭 and empty groups are left out", () => {
  const groups = groupTasks([{ phase: "running", taskState: "in_progress" }, { phase: "blocked", taskState: "in_progress" }, { phase: "x", taskState: "closed" }] as never);
  assert.ok(groups.length >= 2);
  assert.ok(groups.every(group => group.tasks.length > 0));
});
test("only open Tasks the service marks unassigned go in the unassigned area", () => {
  assert.equal(isUnowned({ taskState: "todo", stageOwnership: { state: "unassigned", reason: null } } as never), true);
  assert.equal(isUnowned({ taskState: "closed", stageOwnership: { state: "unassigned", reason: null } } as never), false);
  assert.equal(isUnowned({ taskState: "todo", stageOwnership: { state: "none", reason: "x" } } as never), false);
  assert.equal(isUnowned({ taskState: "todo" } as never), false);
});
test("a stage without a short name keeps the first line of its text, without the 名称： label", () => {
  assert.equal(stageName({ id: "12345678-aaaa", shortName: null }, "名称：旧阶段的名字\n交付：x"), "旧阶段的名字");
  assert.equal(stageName({ id: "12345678-aaaa", shortName: null }, "没有前缀的第一行\n第二行"), "没有前缀的第一行");
  assert.equal(stageName({ id: "12345678-aaaa", shortName: null }, "名称: 英文冒号"), "英文冒号");
  assert.deepEqual(stageLabel({ id: "a", shortName: "团队试用", dueOn: "2026-12-09" }, { id: "a", deliverable: "x" }), { name: "团队试用", due: { text: "12-09", title: "2026-12-09" } });
  assert.equal(stageLabel(undefined, { id: "a", deliverable: "名称：旧\n" }).due, null, "an unread projection says nothing about the date");
  assert.equal(stageLabel({ id: "a", shortName: null, dueOn: null }, { id: "a", deliverable: "旧" }).due?.text, "未定");
});
