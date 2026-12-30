/** 日程 (canvas boards 46, 47): the service's routines as rows of today, and the dated things of the next seven days. */
import assert from "node:assert/strict";
import test from "node:test";
import type { RoutineHealthItem } from "@evoloop/contracts/routine-health";
import { dayTicks, everyWords, inDayOrder, misfireWords, nextAt, nextWords, outcomeWords, recentRuns, repeats, runsSaid, troubles, weekOf, whenParts, whenWords, routineRow, overdueLine, skipWords } from "../src/shared/schedules";
import { clockTime } from "../src/shared/day";
import { dotLook, squareLook } from "../src/renderer/pages/schedule/look";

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
  assert.deepEqual(looks(item({ lastTrigger: trigger("2026-12-27T02:00:00", "created", "done") })), { band: null, ticks: [{ at: at("2026-12-27T02:00:00"), look: "done", said: "办完了" }] });
  assert.equal(looks(item({ lastTrigger: trigger("2026-12-27T02:00:00", "created", "in_progress") })).ticks[0]!.look, "doing", "a Task that was opened is not done yet");
  assert.equal(looks(item({ lastTrigger: trigger("2026-12-27T02:00:00", "skipped") })).ticks[0]!.look, "skipped");
  assert.equal(looks(item()).ticks[0]!.look, "past", "nothing on record: the time is only said to have passed");
  assert.equal(looks(item({ overdue: { expectedAtUtc: iso("2026-12-27T02:00:00") } })).ticks[0]!.look, "missed");
  assert.deepEqual(looks(item({ rule: { kind: "daily", localTime: "21:00" } })).ticks, [{ at: at("2026-12-27T21:00:00"), look: "ahead" }]);
  const three = looks(item({ rule: { kind: "interval", anchorUtc: iso("2026-12-01T00:00:00"), everyMinutes: 180 } }));
  assert.deepEqual(three.ticks.map(tick => tick.look), ["past", "past", "past", "past", "past", "ahead", "ahead", "ahead"]);
  assert.deepEqual(looks(item({ rule: { kind: "interval", anchorUtc: iso("2026-12-01T00:00:00"), everyMinutes: 5 } })),
    { band: { ran: [], unknown: [at("2026-12-27T00:00:00"), now], missed: null, skipped: [], ahead: true }, ticks: [] }, "an older service lists nothing: what ran is not known");
  assert.deepEqual(looks(item({ state: "stopped", nextAtUtc: null })).ticks, [], "a stopped one has nothing coming and nothing to claim of the past");
});

test("a timed Task that repeats daily is a row, at the time of day of its last one; a one-off is a dated thing", () => {
  const series = item({ kind: "timed_series", rule: null, repeat: "daily", lastTrigger: trigger("2026-12-26T09:00:00", "created", "done"), nextAtUtc: iso("2026-12-27T09:00:00"), overdue: { expectedAtUtc: iso("2026-12-27T09:00:00") } });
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
  assert.equal(dayTicks(queued, zone, now).ticks[0]!.look, "queued");
});

test("a next time that has come and is not yet recorded is not said to be a minute away", () => {
  assert.equal(nextWords(iso("2026-12-27T14:40:00"), zone, now), "到点了");
});

test("a repeating timed Task that has no last one is told the time of its next", () => {
  const fresh = item({ kind: "timed_series", rule: null, repeat: "daily", lastTrigger: null, nextAtUtc: iso("2026-12-28T09:00:00") });
  assert.equal(whenWords(fresh, zone, now), "每天 09:00");
});

test("a series draws no dot at a passed time it has nothing on record for: it may not have begun then", () => {
  const made = { kind: "timed_series", rule: null, repeat: "daily", watermarkUtc: null } as const;
  // Its first run is tomorrow: nothing was to happen at 09:00 today.
  const fresh = item({ ...made, lastTrigger: trigger("2026-12-28T09:00:00", "created", "todo"), nextAtUtc: iso("2026-12-28T09:00:00") });
  assert.deepEqual(dayTicks(fresh, zone, now).ticks, []);
  const tonight = item({ ...made, lastTrigger: trigger("2026-12-27T21:00:00", "created", "todo"), nextAtUtc: iso("2026-12-27T21:00:00") });
  assert.deepEqual(dayTicks(tonight, zone, now).ticks, [{ at: at("2026-12-27T21:00:00"), look: "ahead" }]);
  // One that should have run and left nothing is still said to have.
  const overdue = item({ ...made, lastTrigger: trigger("2026-12-26T09:00:00", "created", "done"), nextAtUtc: iso("2026-12-28T09:00:00"), overdue: { expectedAtUtc: iso("2026-12-27T09:00:00") } });
  assert.deepEqual(dayTicks(overdue, zone, now).ticks.map(tick => tick.look), ["missed"]);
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

const every = (everyMinutes: number, more: Partial<RoutineHealthItem> = {}) => item({ rule: { kind: "interval", anchorUtc: iso("2026-12-01T00:00:00"), everyMinutes }, ...more });

test("what is shown large is the time of a daily one, and the whole of how often for the rest", () => {
  assert.deepEqual(whenParts(item(), zone, now), { often: "每天", main: "02:00" });
  assert.deepEqual([5, 180, 4320].map(minutes => whenParts(every(minutes), zone, now)), [{ often: null, main: "每 5 分钟" }, { often: null, main: "每 3 小时" }, { often: null, main: "每 3 天" }]);
  assert.deepEqual(whenParts(item(), null, now), { often: null, main: "每天" });
});

test("a Task a routine made is not listed a second time in the seven days as one to begin", () => {
  const made = (taskId: string, planned: string, state = "todo") => ({ plannedAtUtc: iso(planned), observedAtUtc: null, outcome: "created" as const, reason: "", task: { taskId, title: taskId, state } });
  const series = item({ kind: "timed_series", rule: null, repeat: "daily", rootTaskId: "first", lastTrigger: made("today", "2026-12-27T09:00:00", "in_progress"), nextAtUtc: iso("2026-12-28T09:00:00") });
  const once = item({ id: "o", kind: "timed_series", rule: null, repeat: "none", title: "试一次", rootTaskId: "once", lastTrigger: made("once", "2026-12-29T15:00:00"), nextAtUtc: iso("2026-12-29T15:00:00") });
  const row = (id: string, planned: { startAt?: string; dueAt?: string }) => ({ id, title: id, at: { waits: null }, planned });
  const ids = (items: RoutineHealthItem[], tasks: ReturnType<typeof row>[]) => weekOf(items, [], zone, now, tasks).days.flatMap(day => day.items.map(each => each.id));
  assert.deepEqual(ids([series, once], [row("today", { startAt: iso("2026-12-27T09:00:00") }), row("once", { startAt: iso("2026-12-29T15:00:00"), dueAt: iso("2026-12-30T15:00:00") })]), ["o", "once:due"]);
  // Its time gone by and not begun, the service names no next one: the day set for beginning is all there is left to say.
  const gone = { ...once, nextAtUtc: null, lastTrigger: made("once", "2026-12-27T10:00:00") };
  assert.deepEqual(ids([gone], [row("once", { startAt: iso("2026-12-27T10:00:00") })]), ["once:start"]);
});

test("a repeating timed Task whose time was changed is told the new one, and what already ran today stays where it ran", () => {
  const moved = item({ kind: "timed_series", rule: null, repeat: "daily", lastTrigger: trigger("2026-12-27T09:00:00", "created", "done"), nextAtUtc: iso("2026-12-27T15:00:00") });
  assert.equal(whenWords(moved, zone, now), "每天 15:00");
  assert.deepEqual(dayTicks(moved, zone, now).ticks, [{ at: at("2026-12-27T09:00:00"), look: "done", said: "办完了" }, { at: at("2026-12-27T15:00:00"), look: "ahead" }]);
});

test("the next of one that comes by the minute is counted on from what was read; a daily one is left as it was read", () => {
  assert.equal(nextAt(every(5, { nextAtUtc: iso("2026-12-27T14:30:00") }), now), iso("2026-12-27T14:45:00"));
  assert.equal(nextAt(every(5, { nextAtUtc: iso("2026-12-27T14:45:00") }), now), iso("2026-12-27T14:45:00"));
  assert.equal(nextAt(item({ nextAtUtc: iso("2026-12-27T14:00:00") }), now), iso("2026-12-27T14:00:00"));
});

test("the day ends at the next midnight, also on the days the clocks change", () => {
  const la = "America/Los_Angeles", daily = (localTime: string) => item({ rule: { kind: "daily", localTime }, timezone: la });
  assert.equal(whenWords(daily("23:30"), la, Date.parse("2026-11-01T12:00:00-08:00")), "每天 23:30");
  assert.equal(dayTicks(daily("00:30"), la, Date.parse("2026-03-08T12:00:00-07:00")).ticks.length, 1);
});

test("the last times a routine came round: what became of each, a late one told apart, nothing made up where the service lists none", () => {
  const run = (planned: string, state: "created" | "queued" | "skipped", task: string | null, observed = planned) =>
    ({ plannedAtUtc: iso(planned), observedAtUtc: iso(observed), state, task: task ? { taskId: "t", state: task } : null });
  // The contract does not name `recent` yet: it comes with the service change.
  const withRecent = (recent: unknown[]) => Object.assign(item(), { recent });
  const listed = withRecent([
    run("2026-12-21T02:00:00", "created", "done"),
    run("2026-12-22T02:00:00", "created", "done", "2026-12-22T08:02:00"),
    run("2026-12-23T02:00:00", "created", "in_progress"),
    run("2026-12-24T02:00:00", "created", "cancelled"),
    run("2026-12-25T02:00:00", "skipped", null),
    run("2026-12-26T02:00:00", "queued", null),
    run("2026-12-27T02:00:00", "created", null),
  ]);
  const runs = recentRuns(listed, zone);
  assert.deepEqual(runs.map(each => each.ran), ["done", "late", "open", "cancelled", "skipped", "queued", "unknown"], "oldest first, as they are listed");
  assert.deepEqual(runs.slice(0, 2).map(each => each.words), ["12月21日 02:00 办完了", "12月22日 02:00 晚了才开，办完了"]);
  assert.equal(recentRuns(withRecent([run("2026-12-27T02:00:00", "created", "todo", "2026-12-27T02:30:00")]), zone)[0]!.words, "12月27日 02:00 开了任务，还没办完", "half an hour is the service's own grace");
  assert.equal(recentRuns(withRecent([run("2026-12-27T02:00:00", "created", "todo", "2026-12-27T09:00:00")]), zone)[0]!.words, "12月27日 02:00 晚了才开，还没办完");
  assert.deepEqual(recentRuns(item(), zone), [], "an older service, or a timed series, lists none");
  assert.deepEqual(recentRuns(withRecent([]), zone), []);
  assert.deepEqual(recentRuns(listed, null), [], "no zone heard of yet: no days are written");
  assert.equal(recentRuns(withRecent([...listed.recent, run("2026-12-28T02:00:00", "created", "done")]), zone).length, 7);
  // A square cannot be heard: what a sighted reader tells apart is said apart, the late ones too.
  assert.equal(runsSaid(runs), "最近 7 次：办完了 1 次；晚了才开，办完了 1 次；开了任务，还没办完 1 次；开的任务取消了 1 次；跳过了 1 次；排着，还没开任务 1 次；开了任务，结果没读到 1 次");
  const twice = recentRuns(withRecent([run("2026-12-26T02:00:00", "created", "done"), run("2026-12-27T02:00:00", "created", "done")]), zone);
  assert.equal(runsSaid(twice), "最近 2 次：办完了 2 次");
  assert.equal(runsSaid([]), "");
});

test("one that ran late is not drawn as one on time: the day's dot says what the square says", () => {
  const late = { ...trigger("2026-12-27T02:00:00", "created", "done"), observedAtUtc: iso("2026-12-27T08:00:00") };
  const row = routineRow(item({ lastTrigger: late, ...{ recent: [{ plannedAtUtc: late.plannedAtUtc, observedAtUtc: late.observedAtUtc, state: "created", task: { taskId: "t", state: "done" } }] } }), zone, now);
  assert.equal(row.ticks[0]!.look, "late");
  assert.equal(row.runs[0]!.ran, "late");
  assert.match(dotLook(row.ticks[0]!.look, row.often), /bg-muted-foreground/);
  assert.match(squareLook(row.runs[0]!.ran), /bg-muted-foreground/);
  assert.equal(dayTicks(item({ lastTrigger: { ...late, observedAtUtc: null } }), zone, now).ticks[0]!.look, "done", "nothing says when it was opened: not called late");
});

test("a routine that comes round many times a day says so, a daily one does not", () => {
  assert.equal(routineRow(every(180), zone, now).often, true);
  assert.equal(routineRow(every(1440), zone, now).often, false);
  assert.equal(routineRow(item(), zone, now).often, false);
});

const recorded = (planned: string, state: "created" | "queued" | "skipped", task?: string) => ({ plannedAtUtc: iso(planned), observedAtUtc: iso(planned), state, task: task ? { taskId: "t", state: task } : null });
/** Once an hour, from midnight, as a service that lists the last records gives it. */
const hourly = (recent: ReturnType<typeof recorded>[], more: Partial<RoutineHealthItem> = {}) => Object.assign(every(60, more), { recent });
const drawn = (value: RoutineHealthItem, when = now) => dayTicks(value, zone, when).ticks.map(tick => `${clockTime(tick.at, zone)} ${tick.look}`);

test("every record of today is drawn by that record: a later skip does not wipe what became of the one before", () => {
  const value = hourly([recorded("2026-12-27T12:00:00", "created", "in_progress"), recorded("2026-12-27T13:00:00", "skipped")]);
  assert.deepEqual(drawn(value).slice(0, 4), ["12:00 doing", "13:00 skipped", "14:00 unsure", "15:00 ahead"]);
});

test("a time with no record is not drawn as one that happened", () => {
  const records = [recorded("2026-12-27T10:00:00", "created", "done")];
  const overdue = hourly(records, { overdue: { expectedAtUtc: iso("2026-12-27T13:00:00") }, watermarkUtc: iso("2026-12-27T12:00:00") });
  assert.deepEqual(drawn(overdue).slice(0, 6), ["10:00 done", "11:00 unsure", "12:00 unsure", "13:00 missed", "14:00 missed", "15:00 ahead"]);
  // Just passed and not yet looked at by the service: it is waiting. Looked past, with nothing kept: not known.
  assert.ok(drawn(hourly(records, { watermarkUtc: iso("2026-12-27T13:00:00") }), at("2026-12-27T14:20:00")).includes("14:00 waiting"));
  assert.ok(drawn(hourly(records, { watermarkUtc: iso("2026-12-27T14:10:00") }), at("2026-12-27T14:20:00")).includes("14:00 unsure"));
});

test("fewer than seven records are all there are, so nothing is drawn before the first; with seven there may be earlier ones", () => {
  assert.equal(drawn(hourly([recorded("2026-12-27T12:00:00", "created", "done")]))[0], "12:00 done");
  assert.equal(drawn(hourly([], { watermarkUtc: iso("2026-12-27T14:40:00") }))[0], "15:00 ahead");
  const seven = ["08", "09", "10", "11", "12", "13", "14"].map(hour => recorded(`2026-12-27T${hour}:00:00`, "created", "done"));
  assert.equal(drawn(hourly(seven))[0], "00:00 unsure");
});

test("the head of the last times names the time that has no record, with or without any record", () => {
  assert.equal(overdueLine(item({ overdue: { expectedAtUtc: iso("2026-12-25T09:00:00") } }), zone, now), "12月25日 09:00 该跑，没有记录");
  assert.equal(overdueLine(item(), zone, now), null);
  assert.equal(overdueLine(item({ overdue: { expectedAtUtc: iso("2026-12-25T09:00:00") } }), null, now), null);
});

test("why a time was skipped is said only where the record says it in words", () => {
  assert.equal(skipWords("overlap skipped"), "当时上一次开的任务还没办完");
  assert.equal(skipWords("每日例行任务合并：这一份按跳过记录"), "每日例行任务合并：这一份按跳过记录");
  assert.equal(skipWords("scheduled"), null);
  assert.equal(skipWords(""), null);
});



test("with no record at all, a time the scheduler has not looked at yet is still said", () => {
  // Never triggered, and the watermark stands before 14:00: the service does not call it overdue for a while.
  assert.ok(drawn(hourly([], { watermarkUtc: iso("2026-12-27T13:30:00") })).includes("14:00 unsure"));
  assert.ok(!drawn(hourly([], { watermarkUtc: iso("2026-12-27T13:30:00") })).some(tick => tick.startsWith("13:00")), "looked at, and nothing before the first record");
});

test("the head line goes as soon as a record of that time or later has been read", () => {
  const value = item({ overdue: { expectedAtUtc: iso("2026-12-27T09:00:00") } });
  assert.equal(overdueLine(value, zone, now, [{ plannedAtUtc: iso("2026-12-26T09:00:00") }]), "09:00 该跑，没有记录");
  assert.equal(overdueLine(value, zone, now, [{ plannedAtUtc: iso("2026-12-27T09:00:00") }]), null);
  assert.equal(overdueLine(value, zone, now, [{ plannedAtUtc: iso("2026-12-27T10:00:00") }]), null);
});

test("a schedule with no time left, its authorization over, is not said to be due", () => {
  const records = [recorded("2026-12-27T10:00:00", "created", "done")];
  const over = hourly(records, { nextAtUtc: null, watermarkUtc: iso("2026-12-27T10:30:00") });
  assert.deepEqual(drawn(over, at("2026-12-27T14:10:00")), ["10:00 done", "11:00 unsure", "12:00 unsure", "13:00 unsure", "14:00 unsure"]);
  const overdue = hourly(records, { nextAtUtc: null, watermarkUtc: iso("2026-12-27T10:30:00"), overdue: { expectedAtUtc: iso("2026-12-27T11:00:00") } });
  assert.deepEqual(drawn(overdue, at("2026-12-27T14:10:00")).slice(0, 3), ["10:00 done", "11:00 missed", "12:00 unsure"]);
});

/** Every five minutes: too close together for dots, so a band. */
const often = (recent: ReturnType<typeof recorded>[], more: Partial<RoutineHealthItem> = {}) => Object.assign(every(5, more), { recent });
const bandOf = (value: RoutineHealthItem) => dayTicks(value, zone, now).band!;
/** The times of day `minutes` apart from `first`. */
const times = (first: string, count: number, minutes: number) => Array.from({ length: count }, (_, n) => at(`2026-12-27T${first}:00`) + n * minutes * 60_000);
const made = (planned: number, state: "created" | "skipped" = "created") => ({ plannedAtUtc: new Date(planned).toISOString(), observedAtUtc: new Date(planned).toISOString(), state, task: null });

test("a band draws as run only what is on record: one made minutes ago does not run back to midnight", () => {
  const [first, , last] = times("14:00", 3, 5);
  assert.deepEqual(bandOf(often(times("14:00", 3, 5).map(one => made(one)))), { ran: [[first, last]], unknown: null, missed: null, skipped: [], ahead: true });
  assert.deepEqual(bandOf(often([])), { ran: [], unknown: null, missed: null, skipped: [], ahead: true }, "nothing has been triggered");
});

test("when the list is full what came before it is not known; when it reaches back into yesterday the day is covered from midnight", () => {
  const seven = times("14:00", 7, 5);
  assert.deepEqual(bandOf(often(seven.map(one => made(one)))).unknown, [at("2026-12-27T00:00:00"), seven[0]]);
  const over = [made(at("2026-12-26T23:55:00")), made(at("2026-12-27T00:00:00")), made(at("2026-12-27T00:05:00"))];
  assert.deepEqual(bandOf(often(over)).ran, [[at("2026-12-27T00:00:00"), at("2026-12-27T00:05:00")]]);
  assert.equal(bandOf(often(over)).unknown, null);
  assert.deepEqual(bandOf(often([made(at("2026-12-26T12:00:00"))])), { ran: [], unknown: null, missed: null, skipped: [], ahead: true }, "nothing of today");
});

test("a band says what was skipped, and from when one was due that did not come", () => {
  const [first, second, third] = times("13:00", 3, 5);
  assert.deepEqual(bandOf(often([made(first!), made(second!, "skipped"), made(third!, "skipped")])).skipped, [second, third]);
  const due = bandOf(often([made(first!)], { overdue: { expectedAtUtc: iso("2026-12-27T13:05:00") } }));
  assert.deepEqual([due.ran, due.missed], [[[first, first]], [at("2026-12-27T13:05:00"), now]]);
  assert.equal(bandOf(often([], { state: "stopped", nextAtUtc: null })).ahead, false);
  assert.equal(bandOf(often([], { nextAtUtc: null })).ahead, false, "its authorization is over");
});

test("a band does not join across a stretch with no record: paused, asleep, or the service down, and only the latest made up", () => {
  const stretch = (first: string, count: number) => times(first, count, 5), ends = (all: number[]) => [all[0], all.at(-1)];
  const morning = stretch("09:00", 4), back = stretch("14:05", 3);
  const paused = bandOf(often([...morning, ...back].map(one => made(one))));
  assert.deepEqual([paused.ran, paused.unknown], [[ends(morning), ends(back)], [at("2026-12-27T00:00:00"), morning[0]]]);
  const yesterday = [made(at("2026-12-26T12:00:00")), made(at("2026-12-26T12:05:00"))], today = stretch("14:10", 2);
  assert.deepEqual(bandOf(often([...yesterday, ...today.map(one => made(one))])).ran, [ends(today)], "nothing says it ran in between: the day does not begin at midnight");
  assert.deepEqual(bandOf(often(stretch("14:00", 2).map((one, n) => made(one + n * 90_000)))).ran, [[at("2026-12-27T14:00:00"), at("2026-12-27T14:06:30")]], "a little late is still the next one");
});
