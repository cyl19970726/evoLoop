// The 里程碑 table on 总览 in words and figures (features/stages/milestonePresentation.ts): rows, days left, 没人在推, the bar share, the time axis.
// Every number handed to a figure must be finite: a projection with nothing to compare (no Tasks, no dates, an unreadable day) draws no bar and no axis.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { StageProjection, StageProjectionStage } from "@evoloop/contracts/stage-projection";
import { countLabel, dayNumber, foldedHeading, milestoneAxis, milestoneName, boardRows, outsideCount, shareLabel } from "../src/features/stages/milestonePresentation.ts";

const zero = { inProgress: 0, blocked: 0, notStarted: 0, closed: 0, total: 0 };
const stage = (id: string, extra: Partial<StageProjectionStage> = {}): StageProjectionStage => ({
  id, goalId: "g", shortName: `里程碑 ${id}`, dueOn: null, checkMethod: null, ladderKeys: [], state: "active", status: "accepted_no_tasks", statusLabel: "已接受还没有任务",
  latestReview: null, tasks: zero, inMainTable: true, ...extra,
});
const projection = (stages: StageProjectionStage[], extra: Partial<StageProjection> = {}): StageProjection => ({
  asOf: "2026-11-28T08:00:00.000Z", today: "2026-11-28", timeZone: "Asia/Tashkent", stages, tasksNoStage: { unowned: 0, declared: 15 }, currentStageId: null, currentNote: null, ...extra,
});
const tasks = (open: number, closed = 0) => ({ inProgress: open, blocked: 0, notStarted: 0, closed, total: open + closed });

// The canvas's five milestones: 12-02 (current, 17), 12-07 (26), 12-09 (none), 12-14 (8), 12-16 (1).
const five = projection([
  stage("a", { dueOn: "2026-12-02", status: "in_progress", statusLabel: "进行中", tasks: tasks(17) }),
  stage("b", { dueOn: "2026-12-07", status: "in_progress", statusLabel: "进行中", tasks: tasks(26) }),
  stage("c", { dueOn: "2026-12-09" }),
  stage("d", { dueOn: "2026-12-14", status: "in_progress", statusLabel: "进行中", tasks: tasks(6, 2) }),
  stage("e", { dueOn: "2026-12-16", status: "in_progress", statusLabel: "进行中", tasks: tasks(1) }),
], { currentStageId: "a" });

test("a row: the due date as MM-DD, the days left, the open Tasks and a bar against the row with the most", () => {
  const { main } = boardRows(five);
  assert.deepEqual(main.map(row => [row.date.text, row.when.text, row.open, row.current]), [
    ["12-02", "还有 4 天", 17, true], ["12-07", "还有 9 天", 26, false], ["12-09", "还有 11 天", 0, false], ["12-14", "还有 16 天", 6, false], ["12-16", "还有 18 天", 1, false]]);
  assert.equal(main.filter(row => row.current).length, 1, "only the one the service names is current");
  assert.equal(main[1]!.share, 100);
  assert.ok(Math.abs(main[0]!.share! - (17 / 26) * 100) < 1e-9);
  assert.ok(main.every(row => row.share === null || Number.isFinite(row.share)), "every share is a finite number");
  assert.equal(main[3]!.closed, 2, "closed Tasks are kept apart, not counted in the number");
  assert.match(countLabel(main[3]!), /未关闭的任务 6 项，另有 2 项已关闭/);
  assert.match(shareLabel(main[0]!, main), /最多的一个里程碑有 26 项；不表示进度/);
});

test("a milestone with no open Task keeps its row and says 没人在推; with no Tasks anywhere no bar is drawn (never 0/0)", () => {
  const { main } = boardRows(five);
  assert.deepEqual(main.filter(row => row.nobody).map(row => row.id), ["c"]);
  const empty = boardRows(projection([stage("x", { dueOn: "2026-12-02" }), stage("y", { dueOn: "2026-12-05" })])).main;
  assert.deepEqual(empty.map(row => [row.nobody, row.share]), [[true, null], [true, null]]);
});

test("today, past due, no due date, not accepted and reviewed each say their own thing", () => {
  const p = projection([
    stage("today", { dueOn: "2026-11-28", tasks: tasks(1), status: "in_progress", statusLabel: "进行中" }),
    stage("late", { dueOn: "2026-11-25", tasks: tasks(2), status: "overdue_awaiting_review", statusLabel: "已到期待回看" }),
    stage("undated", { tasks: tasks(1), status: "in_progress", statusLabel: "进行中" }),
    stage("proposed", { dueOn: "2026-12-20", state: "proposed", status: "not_accepted", statusLabel: "未接受" }),
    stage("done", { dueOn: "2026-11-20", state: "reviewed", status: "achieved", statusLabel: "达成", tasks: tasks(0, 3) }),
  ]);
  const by = Object.fromEntries(boardRows(p).main.map(row => [row.id, row]));
  assert.equal(by.today!.when.text, "今天到期");
  assert.deepEqual([by.late!.when.text, by.late!.when.chip?.overdue], ["过了 3 天", true]);
  assert.deepEqual([by.undated!.date.text, by.undated!.when.text], ["未定", "没有到期日"]);
  assert.equal(by.proposed!.when.text, "未接受");
  assert.equal(by.proposed!.nobody, false, "a proposed milestone is not 没人在推: it cannot have Tasks yet");
  assert.deepEqual([by.done!.when.text, by.done!.nobody], ["达成", false], "a reviewed one shows the service's word, never 没人在推");
});

test("the time axis: today at the left end, each dated milestone at its day, the one nobody works towards flagged", () => {
  const axis = milestoneAxis(five, boardRows(five).main)!;
  assert.equal(axis.today, dayNumber("2026-11-28"));
  assert.equal(axis.start, axis.today, "today is the left end");
  assert.equal(axis.end, dayNumber("2026-12-16"));
  assert.ok([axis.start, axis.end, axis.today, ...axis.marks.map(mark => mark.at)].every(Number.isFinite));
  assert.deepEqual(axis.marks.map(mark => mark.label), ["12-02", "12-07", "12-09", "12-14", "12-16"]);
  assert.deepEqual(axis.marks.filter(mark => mark.current).map(mark => mark.label), ["12-02"]);
  assert.deepEqual(axis.marks.filter(mark => mark.flagged).map(mark => [mark.label, mark.flagged, mark.tone]), [["12-09", "没人在推", "waiting"]]);
  assert.match(axis.label, /今天 11-28；5 个里程碑分别在 12-02（当前）、12-07、12-09、12-14、12-16 到期/);
  // The narrow axis keeps the current date and the last one; the wide one hides a date that would run into the one before it.
  assert.deepEqual(axis.compactMarks.filter(mark => !mark.hideLabel).map(mark => mark.label), ["12-02", "12-16"]);
  const crowded = projection([stage("p", { dueOn: "2026-12-01" }), stage("q", { dueOn: "2026-12-02" }), stage("r", { dueOn: "2027-01-28" })], { currentStageId: "q" });
  const marks = milestoneAxis(crowded, boardRows(crowded).main)!.marks;
  assert.deepEqual(marks.map(mark => [mark.label, !!mark.hideLabel]), [["12-01", true], ["12-02", false], ["01-28", false]], "the current date is never hidden");
});

test("the axis starts at a past-due milestone, leaves out reviewed and undated ones, and is not drawn when there is nothing to place", () => {
  const p = projection([stage("late", { dueOn: "2026-11-25", tasks: tasks(1), status: "overdue_awaiting_review", statusLabel: "已到期待回看" }), stage("next", { dueOn: "2026-12-02" }),
    stage("done", { dueOn: "2026-11-01", state: "reviewed", status: "achieved", statusLabel: "达成" }), stage("undated")]);
  const axis = milestoneAxis(p, boardRows(p).main)!;
  assert.equal(axis.start, dayNumber("2026-11-25"));
  assert.deepEqual(axis.marks.map(mark => mark.label), ["11-25", "12-02"]);
  assert.equal(axis.marks[0]!.flagged, "已到期待回看");
  assert.match(axis.label, /另有 1 个没有到期日/);
  assert.equal(milestoneAxis(projection([stage("undated")]), boardRows(projection([stage("undated")])).main), null, "no dated milestone: no axis");
  const unreadable = projection([stage("a", { dueOn: "2026-12-02" })], { today: "not a day" });
  assert.equal(milestoneAxis(unreadable, boardRows(unreadable).main), null, "an unreadable today: no axis, never NaN");
  const sameDay = projection([stage("a", { dueOn: "2026-11-28" })]);
  const one = milestoneAxis(sameDay, boardRows(sameDay).main)!;
  assert.ok(one.end > one.start, "a milestone due today still gives the axis a length");
});

test("names, the fold heading and the count of Tasks outside every milestone", () => {
  assert.equal(milestoneName({ shortName: null }, "名称：旧阶段的名字\n交付：x"), "旧阶段的名字");
  assert.equal(milestoneName({ shortName: null }), "未命名里程碑", "never the id");
  const p = projection([stage("m"), stage("old1", { shortName: null, state: "reviewed", inMainTable: false }), stage("old2", { shortName: null, state: "reviewed", inMainTable: false })]);
  const { folded } = boardRows(p);
  assert.equal(foldedHeading(folded, p), "已回看的 2 个");
  const mixed = projection([stage("m"), stage("old", { shortName: null, state: "reviewed", inMainTable: false }), stage("nameless", { shortName: null, inMainTable: false })]);
  assert.equal(foldedHeading(boardRows(mixed).folded, mixed), "已回看或没有短名的 2 个");
  assert.deepEqual(outsideCount({ tasksNoStage: { unowned: 2, declared: 13 } }), { total: 15, unowned: 2 });
});
