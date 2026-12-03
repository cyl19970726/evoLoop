// The 里程碑 table on 总览 in words and figures (features/stages/milestonePresentation.ts): rows, days left, 没人在推, the bar share, the time axis.
// Every number handed to a figure must be finite: a projection with nothing to compare (no Tasks, no dates, an unreadable day) draws no bar and no axis.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { StageProjection, StageProjectionStage } from "@evoloop/contracts/stage-projection";
import { LABEL_GAP, PHONE_ROW_LIMIT, phoneRows, boardRows, countLabel, dayNumber, foldedHeading, goalLine, milestoneAxis, milestoneName, outsideCount, shareLabel, statusLook, statusIcon, filterMilestoneName } from "../src/features/stages/milestonePresentation.ts";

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

test("a due date keeps MM-DD for this year, and its own year once it is not — the same rule localMinute uses, not read as this coming January", () => {
  const nextYear = projection([stage("this-year", { dueOn: "2026-12-20" }), stage("next-year", { dueOn: "2027-01-28" })]);
  const { main } = boardRows(nextYear);
  assert.deepEqual(main.map(row => row.date.text), ["12-20", "2027-01-28"]);
  // The title (the hover, and a phone's only way to see the full date) is always the plain ISO day, year included,
  // whichever text is shown.
  assert.deepEqual(main.map(row => row.date.title), ["2026-12-20", "2027-01-28"]);
  // A due date in the PAST year (an overdue milestone never reviewed) gets the same treatment, not just a future one.
  const lastYear = projection([stage("overdue-last-year", { dueOn: "2025-12-30", status: "overdue_awaiting_review", statusLabel: "已到期待回看" })]);
  assert.equal(boardRows(lastYear).main[0]!.date.text, "2025-12-30");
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
  // The current date comes right after today's word, before the dates around it.
  const crowded = projection([stage("p", { dueOn: "2026-12-08" }), stage("q", { dueOn: "2026-12-09" }), stage("r", { dueOn: "2027-01-28" })], { currentStageId: "q" });
  const marks = milestoneAxis(crowded, boardRows(crowded).main)!.marks;
  // r is due the next year: its label keeps "2027-" (milestonePresentation.ts's date.text, the same year-only-
  // when-not-this-one's rule settings/versionPresentation.ts's localMinute uses), not "01-28" read as this January.
  assert.deepEqual(marks.map(mark => [mark.label, !!mark.hideLabel]), [["12-08", true], ["12-09", false], ["2027-01-28", false]], "the current date wins over its neighbour");
});

/** The centres of the labels an axis writes, in percent of its length: today's word and every date not hidden. */
const written = (axis: NonNullable<ReturnType<typeof milestoneAxis>>, compact = false) => {
  const at = (value: number) => ((value - axis.start) / (axis.end - axis.start)) * 100;
  return [at(axis.today), ...(compact ? axis.compactMarks : axis.marks).filter(mark => !mark.hideLabel).map(mark => at(mark.at))];
};
const keepsApart = (centres: number[], gap: number) => centres.every((a, i) => centres.every((b, j) => i === j || Math.abs(a - b) >= gap));

test("no two labels on the axis run into each other: the cases the review named, checked on the phone and the wide axis", () => {
  // The current milestone one day past due, right next to today: today's word stays, the current date gives way (its mark and the row keep it).
  const overdue = projection([stage("late", { dueOn: "2026-12-02", tasks: tasks(1), status: "overdue_awaiting_review", statusLabel: "已到期待回看" }),
    stage("b", { dueOn: "2026-12-09" }), stage("c", { dueOn: "2026-12-23" })], { today: "2026-12-03", currentStageId: "late" });
  const a = milestoneAxis(overdue, boardRows(overdue).main)!;
  assert.ok(keepsApart(written(a), LABEL_GAP.wide) && keepsApart(written(a, true), LABEL_GAP.compact));
  assert.equal(a.compactMarks[0]!.hideLabel, true, "on the phone the current date next to 今天 gives way");
  assert.equal(a.label, "时间线：今天 12-03；3 个里程碑分别在 12-02（当前）、12-09、12-23 到期", "the spoken name still says the current date that gave way on the axis");
  // On the phone the current and the last one a day apart: the last one gives way.
  const close = projection([stage("x", { dueOn: "2026-12-15" }), stage("y", { dueOn: "2026-12-16" })], { currentStageId: "x" });
  const b = milestoneAxis(close, boardRows(close).main)!;
  assert.ok(keepsApart(written(b, true), LABEL_GAP.compact));
  assert.deepEqual(b.compactMarks.map(mark => [mark.label, !!mark.hideLabel]), [["12-15", false], ["12-16", true]]);
  // A past-due milestone that is not current, far from today, keeps its date (it used to lose it whenever it came before today).
  const past = projection([stage("old", { dueOn: "2026-11-20", tasks: tasks(1), status: "overdue_awaiting_review", statusLabel: "已到期待回看" }),
    stage("now", { dueOn: "2026-12-20" }), stage("far", { dueOn: "2026-12-30" })], { today: "2026-12-10", currentStageId: "now" });
  const c = milestoneAxis(past, boardRows(past).main)!;
  assert.deepEqual(c.marks.map(mark => [mark.label, !!mark.hideLabel]), [["11-20", false], ["12-20", false], ["12-30", false]]);
  assert.ok(keepsApart(written(c), LABEL_GAP.wide));
  // And over many random sets of dates, never two written labels closer than the gap, at either size.
  let seed = 7; const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 200; round++) {
    const count = 1 + Math.floor(random() * 7);
    const dues = Array.from({ length: count }, () => new Date(Date.UTC(2026, 10, 20 + Math.floor(random() * 50))).toISOString().slice(0, 10));
    const p = projection(dues.map((due, index) => stage(`m${index}`, { dueOn: due })), { currentStageId: `m${Math.floor(random() * count)}` });
    const axis = milestoneAxis(p, boardRows(p).main)!;
    assert.ok(keepsApart(written(axis), LABEL_GAP.wide), `wide ${dues.join(",")}`);
    assert.ok(keepsApart(written(axis, true), LABEL_GAP.compact), `compact ${dues.join(",")}`);
  }
});

test("the goal line: the current milestone's goal, the only goal of a list read whole, or a sentence saying why there is none", () => {
  const goals = [{ id: "g1" }, { id: "g2" }];
  assert.deepEqual(goalLine({ goals: null, complete: false, problem: false }, null), { goalId: null, note: "目标：正在读取", partial: false });
  assert.equal(goalLine({ goals, complete: true, problem: false }, "g2").goalId, "g2");
  assert.equal(goalLine({ goals: [{ id: "g1" }], complete: true, problem: false }, null).goalId, "g1", "the only goal of a whole list");
  assert.equal(goalLine({ goals, complete: true, problem: false }, null).note, "目标：这个项目有 2 个目标");
  assert.equal(goalLine({ goals: [], complete: true, problem: false }, null).note, "目标还没有登记");
  // The first read failed: no goals and a problem is "not read this time", never "none registered".
  assert.deepEqual(goalLine({ goals: [], complete: false, problem: true }, "g1"), { goalId: null, note: "目标这次没有读到", partial: true });
  // Read in part: one goal read is not "the only goal", and the line says the list was not read whole.
  assert.deepEqual(goalLine({ goals: [{ id: "g1" }], complete: false, problem: true }, null), { goalId: null, note: "目标：只读到 1 个，没有读全", partial: true });
  // The current milestone's goal is among those read: shown, with the note that the list is partial.
  assert.deepEqual(goalLine({ goals: [{ id: "g1" }], complete: false, problem: true }, "g1"), { goalId: "g1", note: "", partial: true });
  // A problem with the stages read alongside does not hide goals read whole, and an empty list read whole is "none registered", not "not read".
  assert.equal(goalLine({ goals: [{ id: "g1" }], complete: true, problem: true }, null).goalId, "g1");
  assert.deepEqual(goalLine({ goals: [], complete: true, problem: true }, null), { goalId: null, note: "目标还没有登记", partial: false });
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

test("a status this build does not know draws the question mark instead of breaking the table (a newer service may add one)", () => {
  assert.deepEqual(statusLook("in_progress"), statusIcon.in_progress);
  assert.deepEqual(statusLook("something_new"), statusIcon.review_missing);
  assert.equal(statusLook("something_new").icon, "help");
  const odd = projection([stage("odd", { dueOn: "2026-12-09", status: "something_new" as never, statusLabel: "新状态" })], { currentStageId: null });
  const rows = boardRows(odd).main;
  assert.equal(rows.length, 1, "the row is still listed, with the service's own word");
  assert.equal(rows[0]!.statusLabel, "新状态");
  assert.ok(statusLook(rows[0]!.status).icon);
});

test("goals read whole and empty are 还没有登记 even when the stages read with them failed; only an unfinished list is 没有读到", () => {
  assert.equal(goalLine({ goals: [], complete: true, problem: true }, null).note, "目标还没有登记");
  assert.equal(goalLine({ goals: [], complete: false, problem: true }, null).note, "目标这次没有读到");
  assert.equal(goalLine({ goals: [], complete: false, problem: false }, null).note, "目标这次没有读到", "pages left unread without an error are not 'none registered' either");
});

test("the task list's filter line names the milestone as its row on 今天 does", () => {
  assert.equal(filterMilestoneName({ shortName: "首个可用版本" }, "正文第一行\n第二行", true), "首个可用版本");
  assert.equal(filterMilestoneName({ shortName: " " }, "正文第一行\n第二行", true), milestoneName({ shortName: null }, "正文第一行\n第二行"), "no short name: the first line of its text, as on 今天");
  assert.equal(filterMilestoneName({ shortName: null }, "正文第一行\n第二行", true), "正文第一行");
  assert.equal(filterMilestoneName({ shortName: null }, undefined, false, "任务带的名字"), "任务带的名字", "the records are not read yet: the name a listed Task carries");
  assert.equal(filterMilestoneName({ shortName: null }, undefined, false), "所选里程碑", "never 未命名里程碑 while the text is unread");
  assert.equal(filterMilestoneName(undefined, undefined, true, null), "所选里程碑");
  assert.equal(filterMilestoneName({ shortName: "短名" }, undefined, false), "短名", "a short name needs no record");
});

test("a phone's short list keeps the current milestone: it is the service's word, not the due date's first", () => {
  // Three earlier milestones still in the table (due, waiting to be looked back at) and the current one after them.
  const late = projection([
    stage("a", { dueOn: "2026-11-20" }), stage("b", { dueOn: "2026-11-22" }), stage("c", { dueOn: "2026-11-25" }),
    stage("d", { dueOn: "2026-12-02", status: "in_progress", statusLabel: "进行中", tasks: tasks(4) }), stage("e", { dueOn: "2026-12-09" }),
  ], { currentStageId: "d" });
  const rows = boardRows(late).main;
  assert.deepEqual(rows.map(row => row.id), ["a", "b", "c", "d", "e"], "the table stays in due-date order");
  assert.deepEqual([...phoneRows(rows)], ["a", "b", "d"], "the current milestone takes the last shown place instead of folding away");
  assert.equal(phoneRows(rows).size, PHONE_ROW_LIMIT, "the count behind 还有 N 个 stays the same");
  // The current one already among the first three, no current one, and fewer rows than the limit: the first rows as they are.
  assert.deepEqual([...phoneRows(boardRows(five).main)], ["a", "b", "c"]);
  assert.deepEqual([...phoneRows(boardRows(projection(late.stages)).main)], ["a", "b", "c"]);
  assert.deepEqual([...phoneRows(rows.slice(0, 2))], ["a", "b"]);
});
