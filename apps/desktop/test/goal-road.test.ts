import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GoalMeasure } from "@evoloop/contracts/goal-map";
import { stageStatusLabel, type StageStatus } from "@evoloop/contracts/stage-projection";
import { watched, watchedLine, type GoalMap, type GoalMapStage, type GoalMapTask } from "../src/shared/goal-map";
import { roadLayout, roadsOf, roadSummary, stateCounts } from "../src/renderer/pages/goals/stations";
import { readWhere } from "../src/renderer/pages/goals/where";

const reading = (value: number, readOn: string) => ({ id: `r-${readOn}`, measureId: "m", value, readOn, source: "按当天小票数的", by: "统筹" });
const measure = (more: Partial<GoalMeasure> = {}): GoalMeasure => ({ id: "m", what: "每天走完的订单", unit: "单", target: 10, better: "higher", dueOn: null,
  setBy: "统筹", setAt: "2026-12-01T00:00:00Z", readings: [reading(2, "2026-12-15"), reading(3, "2026-12-22")], more: false, unreadDays: null, ...more });
const stage = (n: number, status: StageStatus, dueOn: string | null, more: Partial<GoalMapStage> = {}): GoalMapStage =>
  ({ id: `s${n}`, goalId: "g", name: `第 ${n} 站`, dueOn, status, statusLabel: stageStatusLabel[status], current: false, reviewForYou: false, ...more });
const task = (stageId: string, closed: boolean, id = `${stageId}-${closed}`): GoalMapTask => ({ id, title: id, goalId: "g", stageId, place: closed ? "used" : "doing", since: null,
  waitingOn: null, waitingTaskId: null, owner: null, forYou: false, closed, useDueAt: null, sessionId: null, pullRequest: null });
const map = (held: GoalMeasure | null, stages: GoalMapStage[] = [], more: Partial<GoalMap> = {}): GoalMap =>
  ({ asOf: "2026-12-23T08:00:00Z", today: "2026-12-23", timeZone: "Asia/Shanghai", measures: true, goals: [{ id: "g", outcome: "网上点单每天都走得通", measure: held }], stages, tasks: [], truncated: false, ...more });
const of = (made: GoalMap) => watched(made, made.goals[0]!);
const road = (made: GoalMap) => roadsOf(made)[0]!;

describe("the number a goal is watched by, in words", () => {
  it("is not spoken of at all by a service from before it could be registered", () => {
    const { measures: _, ...old } = map(null);
    assert.equal(of(old), null);
  });
  it("is said to be undecided only where the service could have had one", () => {
    assert.deepEqual(of(map(null)), { set: false });
    assert.equal(watchedLine(of(map(null))!), "还没定看哪个数");
  });
  it("says what is wanted and what was read last", () => {
    const said = of(map(measure()))!;
    assert.ok(said.set);
    assert.equal(said.target, "每天走完的订单 10 单");
    assert.deepEqual([said.now?.amount, said.now?.unit, said.now?.on, said.now?.source], ["3", "单", "12 月 22 日", "按当天小票数的"]);
    assert.equal(watchedLine(said), "现在 3 单，要到 10 单");
  });
  it("says 不超过 where less is better, and by which day, with the year when it is another", () => {
    const lower = of(map(measure({ what: "对账差错", unit: "笔", target: 2, better: "lower", dueOn: "2026-12-31" })))!;
    assert.ok(lower.set);
    assert.equal(lower.target, "对账差错不超过 2 笔，12 月 31 日前");
    assert.equal(watchedLine(lower), "现在 3 笔，要到不超过 2 笔");
    const later = of(map(measure({ unit: null, dueOn: "2027-01-05" })))!;
    assert.ok(later.set);
    assert.equal(later.target, "每天走完的订单 10，2027 年 1 月 5 日前");
  });
  it("says 还没读过 before the first reading", () => {
    const said = of(map(measure({ readings: [] })))!;
    assert.ok(said.set);
    assert.equal(said.now, null);
    assert.equal(watchedLine(said), "还没读过，要到 10 单");
  });
});

describe("the stations of a goal", () => {
  const stateOf = (one: GoalMapStage, tasks: GoalMapTask[] = [], more: Partial<GoalMap> = {}) => road(map(null, [one], { tasks, ...more })).stations[0]!;

  it("has one saying for each: 统筹在数 for one that is over and not looked back on, else the service's own words", () => {
    assert.deepEqual([stateOf(stage(1, "achieved", null)).state, stateOf(stage(1, "achieved", null)).words], ["achieved", "达成"]);
    assert.deepEqual([stateOf(stage(1, "partially_achieved", null)).state, stateOf(stage(1, "partially_achieved", null)).words], ["partial", "部分达成"]);
    assert.deepEqual([stateOf(stage(1, "overdue_awaiting_review", "2026-12-10")).state, stateOf(stage(1, "overdue_awaiting_review", "2026-12-10")).words], ["counting", "统筹在数"]);
    assert.equal(stateOf(stage(1, "in_progress", null, { reviewForYou: true })).words, "统筹在数");
    assert.deepEqual([stateOf(stage(1, "not_achieved", null)).state, stateOf(stage(1, "not_achieved", null)).words], ["missed", "未达成"]);
    assert.equal(stateOf(stage(1, "accepted_no_tasks", null)).words, "已接受还没有任务");
  });
  it("counts one whose Tasks are all closed as being counted too, whoever reads it, unless not all Tasks were read", () => {
    const one = stage(1, "in_progress", "2027-01-05");
    assert.equal(stateOf(one, [task("s1", true)]).words, "统筹在数");
    assert.equal(stateOf(one, [task("s1", true), task("s1", false)]).words, "进行中");
    assert.equal(stateOf(one).words, "进行中");
    assert.equal(stateOf(one, [task("s1", true)], { truncated: true }).words, "进行中");
    // Nothing is claimed of Tasks that were not all read: one still open, or any at all, may be among the others.
    assert.equal(stateOf({ ...one, reviewForYou: true }, [], { truncated: true }).words, "进行中");
    assert.equal(stateOf(stage(1, "accepted_no_tasks", null), [], { truncated: true }).words, "任务没读全");
    assert.equal(stateOf(stage(1, "overdue_awaiting_review", "2026-12-10"), [], { truncated: true }).words, "统筹在数");
  });
  it("stand in the order of their days, those without one last", () => {
    const stations = road(map(null, [stage(1, "in_progress", null), stage(2, "achieved", "2026-12-03"), stage(3, "in_progress", "2026-12-10")])).stations;
    assert.deepEqual(stations.map(item => item.stage.id), ["s2", "s3", "s1"]);
  });
  it("are counted by state for the head of the page", () => {
    const made = map(null, [stage(1, "achieved", null), stage(2, "achieved", null), stage(3, "partially_achieved", null), stage(4, "overdue_awaiting_review", "2026-12-01"), stage(5, "in_progress", null)]);
    assert.deepEqual(stateCounts(roadsOf(made)), { achieved: 2, partial: 1, counting: 1 });
  });
  it("counts in the head only what is drawn: not the stations of a goal at its end", () => {
    const made = map(measure({ target: 3 }), [stage(1, "achieved", null), stage(2, "overdue_awaiting_review", "2026-12-01")]);
    assert.deepEqual(stateCounts(roadsOf(made)), { achieved: 0, partial: 0, counting: 0 });
  });
});

describe("how far a goal is", () => {
  const done = (n: number) => stage(n, "achieved", `2026-12-0${n}`), open = (n: number, dueOn: string) => stage(n, "in_progress", dueOn);

  it("counts only 达成, and the days over the day the goal was to be there", () => {
    const made = map(measure({ dueOn: "2026-12-10" }), [done(1), done(2), done(3), ...[4, 5, 6, 7].map(n => open(n, "2027-01-05"))]);
    assert.deepEqual(roadSummary(road(made)), { words: "走完 3 站，还有 4 站；过期 13 天", late: true });
  });
  it("goes by the latest day of the stations not finished where the goal names none", () => {
    assert.deepEqual(roadSummary(road(map(null, [done(1), open(2, "2026-12-10"), open(3, "2026-12-17")]))), { words: "走完 1 站，还有 2 站；过期 6 天", late: true });
    assert.deepEqual(roadSummary(road(map(null, [stage(1, "partially_achieved", "2026-12-17"), open(2, "2026-12-12")]))), { words: "2 站，一站都没走完；过期 6 天", late: true });
    assert.deepEqual(roadSummary(road(map(null, [done(1), open(2, "2027-01-05"), open(3, "2027-01-08")]))), { words: "3 站，走完 1 站", late: false });
  });
  it("says so when all are finished, or there is none", () => {
    assert.deepEqual(roadSummary(road(map(null, [done(1), done(2)]))), { words: "2 站都走完了", late: false });
    assert.deepEqual(roadSummary(road(map(null))), { words: "还没有站", late: false });
  });
  it("is at its end only when the number read last is what was wanted", () => {
    const reached = (more: Partial<GoalMeasure>, stages: GoalMapStage[] = []) => road(map(measure(more), stages)).reached;
    assert.equal(reached({ target: 3 }), true);
    assert.equal(reached({ target: 4 }), false);
    assert.equal(reached({ target: 2, readings: [reading(5, "2026-12-15"), reading(1, "2026-12-22")] }), false);
    assert.equal(reached({ better: "lower", target: 3 }), true);
    assert.equal(reached({ better: "lower", target: 2 }), false);
    assert.equal(reached({ readings: [] }), false);
    assert.equal(road(map(null, [done(1)])).reached, false);
    // There: nothing is over any day.
    assert.equal(roadSummary(road(map(measure({ target: 3, dueOn: "2026-12-10" }), [done(1), open(2, "2027-01-05")]))).late, false);
  });
});

describe("where the road is drawn", () => {
  const seven = map(null, Array.from({ length: 7 }, (_, n) => stage(n + 1, n < 3 ? "achieved" : "in_progress", `2026-12-1${n}`, { current: n === 3 })));
  const inside = (outer: { x: number; w: number }, inner: { x: number; w: number }) => inner.x >= outer.x && inner.x + inner.w <= outer.x + outer.w;

  it("has the stations side by side on their line and the goal's card after it, as on the board", () => {
    const row = roadLayout(seven, 1200).rows[0]!;
    assert.deepEqual([row.line.x, row.line.w, row.card.x, row.card.w], [34, 902, 936, 236]);
    assert.equal(Math.round(row.stations[0]!.card.w), 115);
    for (const { card } of row.stations) assert.ok(inside(row.line, card));
    row.stations.slice(1).forEach((one, n) => assert.ok(one.card.x >= row.stations[n]!.card.x + row.stations[n]!.card.w, "they do not cover one another"));
    // 现在在这 stands before the station the service names, and the line is walked up to there.
    assert.ok(row.marker! > row.stations[2]!.card.x + row.stations[2]!.card.w - 1 && row.marker! < row.stations[3]!.card.x);
    assert.equal(row.done, row.marker! - row.line.x);
  });
  it("puts the goal's card before the line in a narrow window, where it can be read without going to the right", () => {
    const row = roadLayout(seven, 650).rows[0]!;
    assert.equal(row.card.x, 20);
    assert.ok(row.line.x >= row.card.x + row.card.w);
    for (const { card } of row.stations) assert.ok(card.w >= 114 && inside(row.line, card));
  });
  it("makes the line longer for many stations, not the cards smaller", () => {
    const many = map(null, Array.from({ length: 14 }, (_, n) => stage(n + 1, "in_progress", `2027-01-${10 + n}`)));
    const drawn = roadLayout(many, 1200), row = drawn.rows[0]!;
    assert.ok(row.stations.every(one => one.card.w >= 114));
    assert.ok(row.card.x >= row.stations.at(-1)!.card.x + row.stations.at(-1)!.card.w);
    assert.ok(drawn.bounds.w >= row.card.x + row.card.w);
  });
  it("lists a goal that is at its end below, not among the roads", () => {
    const made = map(measure({ target: 3 }), [stage(1, "achieved", "2026-12-01")]);
    const drawn = roadLayout(made, 1200);
    assert.deepEqual([drawn.rows.length, drawn.reached.map(item => item.goal.id)], [0, ["g"]]);
    assert.ok(drawn.strip.y + drawn.strip.h <= drawn.bounds.h);
  });
  it("gives the names of many goals at their end the lines they need", () => {
    const made = map(measure({ target: 3 })), many = { ...made, goals: Array.from({ length: 12 }, (_, n) => ({ ...made.goals[0]!, id: `g${n}` })) };
    const drawn = roadLayout(many, 1200);
    assert.ok(drawn.strip.h > roadLayout(made, 1200).strip.h);
    assert.ok(drawn.strip.y + drawn.strip.h <= drawn.bounds.h);
  });
});

describe("which of the three is looked at", () => {
  it("is the canvas the first time, what was looked at last afterwards, and what was kept before is read", () => {
    assert.equal(readWhere(null).view, "canvas");
    assert.equal(readWhere("{}").view, "canvas");
    assert.equal(readWhere('{"list":true}').view, "list");
    assert.equal(readWhere('{"list":false}').view, "canvas");
    for (const view of ["road", "canvas", "list"] as const) assert.equal(readWhere(JSON.stringify({ view })).view, view);
    assert.equal(readWhere('{"view":"somewhere"}').view, "canvas");
  });
});
