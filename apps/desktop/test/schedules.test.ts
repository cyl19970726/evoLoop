/** 日程 (canvas boards 46, 47): the service's routines as rows of today, and the dated things of the next seven days. */
import assert from "node:assert/strict";
import test from "node:test";
import type { RoutineHealthItem } from "@evoloop/contracts/routine-health";
import { dayTicks, everyWords, inDayOrder, misfireWords, nextWords, outcomeWords, repeats, troubles, weekOf, whenWords } from "../src/shared/schedules";

const zone = "Asia/Shanghai";
const at = (text: string) => Date.parse(`${text}+08:00`);
const iso = (text: string) => new Date(at(text)).toISOString();
const now = at("2026-12-27T14:42:00");
const item = (more: Partial<RoutineHealthItem> = {}): RoutineHealthItem => ({ kind: "schedule", id: "s", title: "每日对账", state: "active",
  rule: { kind: "daily", localTime: "02:00" }, timezone: zone, repeat: null, rootTaskId: null, misfire: "latest", lastTrigger: null, consecutiveSkips: 0,
  skippedTotal: null, nextAtUtc: iso("2026-12-28T02:00:00"), overdue: null, lastTaskOpen: false, watermarkUtc: iso("2026-12-27T14:00:00"), ...more });
const trigger = (planned: string, outcome: "created" | "skipped", state?: string) => ({ plannedAtUtc: iso(planned), observedAtUtc: iso(planned), outcome, reason: "",
  task: state ? { taskId: "t", title: "对账", state } : null });

test("when it runs is said in the project's zone, whatever zone it was registered in", () => {
  assert.equal(whenWords(item(), zone, now), "每天 02:00");
  // 18:00 in Los Angeles in December is 10:00 of the next day in Beijing.
  assert.equal(whenWords(item({ rule: { kind: "daily", localTime: "18:00" }, timezone: "America/Los_Angeles" }), zone, now), "每天 10:00");
  assert.equal(whenWords(item({ rule: { kind: "interval", anchorUtc: iso("2026-12-01T00:00:00"), everyMinutes: 5 } }), zone, now), "每 5 分钟");
  assert.equal(whenWords(item(), null, now), "每天", "no zone heard of yet: no time is written");
  assert.deepEqual([1, 60, 180, 1440, 2880, 10080, 90].map(everyWords), ["每 1 分钟", "每小时", "每 3 小时", "每天", "每 2 天", "每周", "每 90 分钟"]);
});

test("today's times of a routine: what the last record says of one, the passed ones plain, the coming ones ahead", () => {
  const looks = (value: RoutineHealthItem) => dayTicks(value, zone, now);
  assert.deepEqual(looks(item({ lastTrigger: trigger("2026-12-27T02:00:00", "created", "done") })), { band: false, ticks: [{ at: at("2026-12-27T02:00:00"), look: "done" }] });
  assert.equal(looks(item({ lastTrigger: trigger("2026-12-27T02:00:00", "created", "in_progress") })).ticks[0]!.look, "doing", "a Task that was opened is not done yet");
  assert.equal(looks(item({ lastTrigger: trigger("2026-12-27T02:00:00", "skipped") })).ticks[0]!.look, "skipped");
  assert.equal(looks(item()).ticks[0]!.look, "past", "nothing on record: the time is only said to have passed");
  assert.equal(looks(item({ overdue: { expectedAtUtc: iso("2026-12-27T02:00:00") } })).ticks[0]!.look, "missed");
  assert.deepEqual(looks(item({ rule: { kind: "daily", localTime: "21:00" } })).ticks, [{ at: at("2026-12-27T21:00:00"), look: "ahead" }]);
  const three = looks(item({ rule: { kind: "interval", anchorUtc: iso("2026-12-01T00:00:00"), everyMinutes: 180 } }));
  assert.deepEqual(three.ticks.map(tick => tick.look), ["past", "past", "past", "past", "past", "ahead", "ahead", "ahead"]);
  assert.deepEqual(looks(item({ rule: { kind: "interval", anchorUtc: iso("2026-12-01T00:00:00"), everyMinutes: 5 } })), { band: true, ticks: [] });
  assert.deepEqual(looks(item({ state: "stopped", nextAtUtc: null })).ticks, [], "a stopped one has nothing coming and nothing to claim of the past");
});

test("a timed Task that repeats daily is a row, at the time of day of its last one; a one-off is a dated thing", () => {
  const series = item({ kind: "timed_series", rule: null, repeat: "daily", lastTrigger: trigger("2026-12-26T09:00:00", "created", "done") });
  assert.equal(repeats(series), true);
  assert.equal(whenWords(series, zone, now), "每天 09:00");
  assert.equal(dayTicks(series, zone, now).ticks[0]!.at, at("2026-12-27T09:00:00"));
  assert.equal(repeats(item({ kind: "timed_series", rule: null, repeat: "none" })), false);
  assert.equal(repeats(item({ rule: { kind: "once", atUtc: iso("2026-12-29T10:00:00") } })), false);
  assert.equal(repeats(item()), true);
});

test("the next time: minutes while it is near, the clock today and tomorrow, then the day", () => {
  const next = (text: string) => nextWords(iso(text), zone, now);
  assert.equal(next("2026-12-27T14:44:00"), "2 分钟后");
  assert.equal(next("2026-12-27T17:00:00"), "17:00");
  assert.equal(next("2026-12-27T21:30:00"), "今晚 21:30");
  assert.equal(next("2026-12-28T02:00:00"), "明天 02:00");
  assert.equal(next("2026-12-30T09:00:00"), "12月30日 09:00");
  assert.equal(nextWords(null, zone, now), "");
  assert.equal(nextWords(iso("2026-12-27T14:44:00"), null, now), "");
});

test("what is wrong is said: a time with no record, and two or more skips in a row", () => {
  const found = troubles([item({ id: "a", overdue: { expectedAtUtc: iso("2026-12-27T02:00:00") } }), item({ id: "b", title: "复盘", consecutiveSkips: 3 }),
    item({ id: "c", consecutiveSkips: 1 }), item({ id: "d", state: "stopped", consecutiveSkips: 5 })], zone, now);
  assert.deepEqual(found, [{ id: "a", words: "“每日对账”02:00 该跑，没有记录。" }, { id: "b", words: "“复盘”连着跳过了 3 次。" }]);
});

test("the seven days hold one-off timed things and the stages that fall due, in their days; finished stages are left out", () => {
  const once = item({ id: "o", kind: "timed_series", rule: null, repeat: "none", title: "试一次恢复备份", nextAtUtc: iso("2026-12-29T15:00:00"), lastTrigger: trigger("2026-12-29T15:00:00", "created", "todo") });
  const far = item({ id: "f", kind: "timed_series", rule: null, repeat: "none", title: "下个月的", nextAtUtc: iso("2027-01-20T15:00:00") });
  const week = weekOf([once, far, item()], [{ id: "g", name: "登录页手机版", dueOn: "2026-12-28", status: "in_progress" }, { id: "h", name: "做完的", dueOn: "2026-12-28", status: "achieved" }], zone, now);
  assert.equal(week.days.length, 7);
  assert.deepEqual(week.days.map(day => day.day), ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  assert.deepEqual(week.days[1]!.items, [{ id: "g", title: "登录页手机版", kind: "stage", time: null, taskId: null }]);
  assert.deepEqual(week.days[2]!.items, [{ id: "o", title: "试一次恢复备份", kind: "task", time: "15:00", taskId: "t" }]);
  assert.equal(week.count, 2);
});

test("a record says only what is known of its Task, and what becomes of a missed time is what was registered", () => {
  assert.equal(outcomeWords("created", "done"), "办完了");
  assert.equal(outcomeWords("created", "in_progress"), "开了任务，还没办完");
  assert.equal(outcomeWords("created", "cancelled"), "开的任务取消了");
  assert.equal(outcomeWords("created", undefined), "开了任务", "its Task is not among those read: nothing is claimed of it");
  assert.equal(outcomeWords("queued", undefined), "排着，还没开任务");
  assert.equal(outcomeWords("skipped", undefined), "跳过了");
  assert.equal(misfireWords({ kind: "skip" }), "错过的不补");
  assert.equal(misfireWords({ kind: "latest" }), "补跑最近一次");
  assert.equal(misfireWords({ kind: "bounded", maxCatchUp: 3 }), "错过的最多补 3 次");
});

test("an occurrence that is only queued has opened no Task, and is not drawn as being done", () => {
  const queued = item({ lastTrigger: { plannedAtUtc: iso("2026-12-27T02:00:00"), observedAtUtc: iso("2026-12-27T02:00:00"), outcome: "queued", reason: "", task: null } });
  assert.equal(dayTicks(queued, zone, now).ticks[0]!.look, "past");
});

test("a next time that has come and is not yet recorded is not said to be a minute away", () => {
  assert.equal(nextWords(iso("2026-12-27T14:40:00"), zone, now), "到点了");
});

test("a repeating timed Task that has no last one is told the time of its next", () => {
  const fresh = item({ kind: "timed_series", rule: null, repeat: "daily", lastTrigger: null, nextAtUtc: iso("2026-12-28T09:00:00") });
  assert.equal(whenWords(fresh, zone, now), "每天 09:00");
});

test("the rows stand as the day goes: the oftenest first, then by the time of day; those not running last", () => {
  const every = (id: string, everyMinutes: number) => item({ id, rule: { kind: "interval", anchorUtc: iso("2026-12-01T00:00:00"), everyMinutes } });
  const daily = (id: string, localTime: string, more: Partial<RoutineHealthItem> = {}) => item({ id, rule: { kind: "daily", localTime }, ...more });
  const given = [daily("evening", "21:00"), daily("stopped", "01:00", { state: "stopped" }), every("three-hourly", 180), daily("morning", "09:00"), every("five", 5)];
  assert.deepEqual(inDayOrder(given, zone, now).map(each => each.id), ["five", "three-hourly", "morning", "evening", "stopped"]);
});

test("the seven days also hold the days set on a Task: when it is to begin, when it is due, and when it was agreed to be tried", () => {
  const row = (id: string, more: object) => ({ id, title: id, at: { waits: null }, ...more });
  const week = weekOf([], [], zone, now, [
    row("开工的", { planned: { startAt: iso("2026-12-28T10:00:00") } }),
    row("要交的", { planned: { dueAt: iso("2026-12-29T18:00:00"), startAt: iso("2026-12-20T10:00:00") } }),
    row("约好试的", { at: { waits: "use", dueAt: iso("2026-12-28T09:00:00") } }),
    row("没有日子的", {}),
  ]);
  assert.deepEqual(week.days[1]!.items, [
    { id: "约好试的:use", title: "约好试的", kind: "use", time: "09:00", taskId: "约好试的" },
    { id: "开工的:start", title: "开工的", kind: "start", time: "10:00", taskId: "开工的" },
  ]);
  assert.deepEqual(week.days[2]!.items, [{ id: "要交的:due", title: "要交的", kind: "due", time: "18:00", taskId: "要交的" }]);
  assert.equal(week.count, 3);
});
