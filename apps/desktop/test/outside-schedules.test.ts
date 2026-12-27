/** 日程 (canvas board 46), what runs on a timer of the computer: rows like the service's own, saying only what was seen. */
import assert from "node:assert/strict";
import test from "node:test";
import type { OutsideRoutine, OutsideRoutines, OutsideSlot } from "@evoloop/contracts/routine-health";
import { listNotes, outsideLast, outsideNext, outsideNow, outsideRuns, outsideTicks, outsideTroubles, outsideWhen, outsidePlace, saysNothing, outsideRow } from "../src/shared/outside-schedules";
import { dotLook } from "../src/renderer/pages/schedule/look";
import { runsSaid } from "../src/shared/schedules";

const zone = "Asia/Shanghai";
const at = (text: string) => Date.parse(`${text}+08:00`);
const iso = (text: string) => new Date(at(text)).toISOString();
const now = at("2026-12-27T14:42:00");
const slot = (expected: string, state: OutsideSlot["state"], seen: string | null = null): OutsideSlot => ({ expectedAtUtc: iso(expected), state, atUtc: seen ? iso(seen) : null });
const outside = (more: Partial<OutsideRoutine> = {}): OutsideRoutine => ({ id: "backup", title: "每天备份", keeper: "值守", when: { kind: "daily", localTime: "05:30", timezone: zone },
  lateMinutes: 60, state: "ran", why: null, atUtc: iso("2026-12-27T05:31:00"), lastGoodAtUtc: iso("2026-12-27T05:31:00"), missedSinceUtc: null, program: null,
  nextAtUtc: iso("2026-12-28T05:30:00"), slots: [slot("2026-12-27T05:30:00", "ran", "2026-12-27T05:31:00")], ...more });
const every = (more: Partial<OutsideRoutine> = {}) => outside({ id: "disk", title: "清磁盘", when: { kind: "interval", everyMinutes: 180 }, slots: [], ...more });
const always = (more: Partial<OutsideRoutine> = {}) => outside({ id: "door", title: "门铃", when: { kind: "always" }, slots: [], atUtc: null, lastGoodAtUtc: null, nextAtUtc: null, state: "running", ...more });

test("when it runs is said in the project's zone, whatever zone its timer goes by", () => {
  assert.deepEqual(outsideWhen(outside(), zone), { often: "每天", main: "05:30" });
  // 14:30 in Los Angeles in December is 06:30 of the next day in Beijing.
  assert.deepEqual(outsideWhen(outside({ when: { kind: "daily", localTime: "14:30", timezone: "America/Los_Angeles" }, nextAtUtc: iso("2026-12-28T06:30:00") }), zone), { often: "每天", main: "06:30" });
  assert.deepEqual(outsideWhen(every(), zone), { often: null, main: "每 3 小时" });
  assert.deepEqual(outsideWhen(always(), zone), { often: null, main: "一直开着" });
  assert.deepEqual(outsideWhen(outside(), null), { often: null, main: "每天" }, "no zone heard of yet: no time is written");
});

test("today's dots say only what was seen: nothing is made up for a time nothing tells of", () => {
  assert.deepEqual(outsideTicks(outside(), zone, now), [{ at: at("2026-12-27T05:30:00"), look: "done" }]);
  const looks = (state: OutsideSlot["state"]) => outsideTicks(outside({ slots: [slot("2026-12-27T05:30:00", state)] }), zone, now).map(tick => tick.look);
  assert.deepEqual((["ran", "failed", "missed", "running", "seen", "unknown", "waiting"] as const).map(looks).flat(), ["done", "failed", "missed", "doing", "seen", "unsure", "waiting"]);
  // Still to come today: the time of the next, and nothing of earlier days.
  const tonight = outside({ slots: [slot("2026-12-26T21:00:00", "ran")], nextAtUtc: iso("2026-12-27T21:00:00") });
  assert.deepEqual(outsideTicks(tonight, zone, now), [{ at: at("2026-12-27T21:00:00"), look: "ahead" }]);
  // By the interval only the last time it was seen is known; the earlier times of today are not drawn.
  const disk = every({ atUtc: iso("2026-12-27T14:00:00"), nextAtUtc: iso("2026-12-27T17:00:00") });
  assert.deepEqual(outsideTicks(disk, zone, now), [{ at: at("2026-12-27T14:00:00"), look: "done" }, { at: at("2026-12-27T17:00:00"), look: "ahead" }]);
  assert.deepEqual(outsideTicks(every({ state: "seen", atUtc: iso("2026-12-27T14:00:00"), nextAtUtc: null }), zone, now), [{ at: at("2026-12-27T14:00:00"), look: "seen" }]);
  assert.deepEqual(outsideTicks(every({ state: "missed", atUtc: iso("2026-12-27T08:00:00"), missedSinceUtc: iso("2026-12-27T11:00:00"), nextAtUtc: null }), zone, now),
    [{ at: at("2026-12-27T08:00:00"), look: "seen" }, { at: at("2026-12-27T11:00:00"), look: "missed" }], "what the last one came to is not said by a later miss");
  assert.deepEqual(outsideTicks(every({ state: "unknown", why: "unreadable", atUtc: null, nextAtUtc: null }), zone, now), []);
  assert.deepEqual(outsideTicks(always(), zone, now), [], "that it is there now says nothing of the day");
  assert.deepEqual(outsideTicks(outside(), null, now), []);
});

test("the last times of a daily one are the times the service could tell of; one not yet late is not among them", () => {
  const slots = ["21", "22", "23", "24", "25", "26", "27"].map((day, n) => slot(`2026-12-${day}T05:30:00`, (["ran", "ran", "seen", "missed", "failed", "unknown", "waiting"] as const)[n]!));
  const runs = outsideRuns(outside({ slots }), zone);
  assert.deepEqual(runs.map(run => run.ran), ["done", "done", "seen", "missed", "failed", "unknown"]);
  assert.equal(runs[0]!.words, "12月21日 05:30 跑成了");
  assert.equal(runsSaid(runs), "最近 6 次：跑成了 2 次；有动静，成没成看不出来 1 次；该跑没跑 1 次；没跑成 1 次；不知道 1 次");
  assert.deepEqual(outsideRuns(every(), zone), []);
});

test("at the right of the row: when it is next, or how it stands when there is no next", () => {
  assert.equal(outsideNext(outside(), zone, now), "明天 05:30");
  assert.equal(outsideNext(always(), zone, now), "开着");
  assert.equal(outsideNext(always({ state: "missed", missedSinceUtc: iso("2026-12-27T10:00:00") }), zone, now), "不在了");
  assert.equal(outsideNext(always({ state: "unknown", why: "gone" }), zone, now), "不知道");
  assert.equal(outsideNext(every({ state: "missed", nextAtUtc: null }), zone, now), "该跑没跑");
  assert.equal(outsideNext(every({ state: "unknown", why: "nothing_yet", nextAtUtc: null }), zone, now), "不知道");
});

test("how it stands is said in words; what cannot be told says why", () => {
  assert.equal(outsideNow(outside()), "跑成了");
  assert.equal(outsideNow(outside({ state: "seen" })), "有动静，成没成看不出来");
  assert.equal(outsideNow(outside({ state: "unknown", why: "unreadable" })), "不知道：读不到它的记录");
  assert.equal(outsideNow(outside({ state: "unknown", why: "muted" })), "不知道：铃静音了，没发");
  assert.equal(outsideNow(always()), "开着");
  assert.deepEqual(outsideLast(outside({ atUtc: iso("2026-12-26T05:31:00"), lastGoodAtUtc: iso("2026-12-25T05:31:00") }), zone, now),
    [["上次看见", "12月26日 05:31"], ["上次跑成", "12月25日 05:31"]]);
  assert.deepEqual(outsideLast(outside(), zone, now), [["上次看见", "05:31"], ["上次跑成", "05:31"]]);
  assert.deepEqual(outsideLast(always(), zone, now), []);
});

test("what failed or did not run is said above the list; what cannot be told is not called trouble", () => {
  const said = (...items: OutsideRoutine[]) => outsideTroubles(items, zone, now).map(trouble => trouble.words);
  assert.deepEqual(said(outside(), outside({ state: "seen" }), outside({ state: "unknown", why: "nothing_yet" })), []);
  assert.deepEqual(said(outside({ state: "missed", missedSinceUtc: iso("2026-12-27T05:30:00") })), ["“每天备份”05:30 该跑没跑。"]);
  assert.deepEqual(said(outside({ state: "missed", missedSinceUtc: iso("2026-12-25T05:30:00") })), ["“每天备份”从 12月25日 05:30 起该跑没跑。"]);
  assert.deepEqual(said(outside({ state: "failed" })), ["“每天备份”05:31 没跑成。"]);
  assert.deepEqual(said(outside({ state: "failed", atUtc: iso("2026-12-26T05:31:00"), missedSinceUtc: iso("2026-12-27T05:30:00") })), ["“每天备份”05:30 没跑成。"]);
  assert.deepEqual(said(outside({ state: "failed", atUtc: null })), ["“每天备份”没跑成。"]);
  assert.deepEqual(said(always({ state: "missed", missedSinceUtc: iso("2026-12-27T10:00:00") })), ["“门铃”从 10:00 起不在了。"]);
  assert.equal(outsideTroubles([outside({ state: "failed" })], zone, now)[0]!.id, "outside:backup");
});

test("the time that did not go well is the one named, not the last that did", () => {
  const said = (item: OutsideRoutine) => outsideTroubles([item], zone, now)[0]!.words;
  // What a bell calls: the last time seen is the last that was sent.
  const bell = outside({ state: "failed", atUtc: iso("2026-12-26T09:01:00"), lastGoodAtUtc: iso("2026-12-26T09:01:00"),
    slots: [slot("2026-12-26T09:00:00", "ran", "2026-12-26T09:01:00"), slot("2026-12-27T09:00:00", "failed", "2026-12-27T09:05:00")] });
  assert.equal(said(bell), "“每天备份”09:00 没跑成。");
  assert.equal(said({ ...bell, atUtc: null, lastGoodAtUtc: null }), "“每天备份”09:00 没跑成。");
});

test("seven days back is as far as the service looks: a silence that reaches the edge is said to be at least so long", () => {
  const slots = ["21", "22", "23", "24", "25", "26", "27"].map(day => slot(`2026-12-${day}T05:30:00`, "missed"));
  const silent = (atUtc: string | null) => outsideTroubles([outside({ state: "missed", atUtc: atUtc && iso(atUtc), missedSinceUtc: iso("2026-12-21T05:30:00"), slots })], zone, now)[0]!.words;
  assert.equal(silent("2026-11-27T05:31:00"), "“每天备份”至少从 12月21日 05:30 起该跑没跑。");
  assert.equal(silent(null), "“每天备份”至少从 12月21日 05:30 起该跑没跑。");
  // It ran the day before yesterday's edge: the time between was missed too, though the two are not quite two days apart.
  assert.equal(silent("2026-12-19T05:31:00"), "“每天备份”至少从 12月21日 05:30 起该跑没跑。");
  assert.equal(silent("2026-12-20T05:31:00"), "“每天备份”从 12月21日 05:30 起该跑没跑。", "the time before it was kept: the silence began there");
});

test("one by the interval that has missed several rounds is said to have since the first", () => {
  const said = (since: string) => outsideTroubles([every({ state: "missed", missedSinceUtc: iso(since), nextAtUtc: null })], zone, now)[0]!.words;
  assert.equal(said("2026-12-27T05:00:00"), "“清磁盘”从 05:00 起该跑没跑。");
  assert.equal(said("2026-12-27T13:00:00"), "“清磁盘”13:00 该跑没跑。");
});

test("that nothing comes again is only said when nothing was left out of the list", () => {
  const list = (more: Partial<OutsideRoutines> = {}): OutsideRoutines => ({ list: "read", wrong: 0, notListed: [], items: [], ...more });
  assert.equal(saysNothing(true, 0, undefined), true);
  assert.equal(saysNothing(true, 0, list()), true);
  assert.equal(saysNothing(true, 1, list()), false);
  assert.equal(saysNothing(false, 0, list()), false);
  assert.equal(saysNothing(true, 0, list({ list: "unreadable" })), false);
  assert.equal(saysNothing(true, 0, list({ wrong: 2 })), false);
});

test("what is wrong with the list is said; an older service, or no list at all, says nothing", () => {
  const list = (more: Partial<OutsideRoutines> = {}): OutsideRoutines => ({ list: "read", wrong: 0, notListed: [], items: [], ...more });
  assert.deepEqual(listNotes(undefined), []);
  assert.deepEqual(listNotes(list()), []);
  assert.deepEqual(listNotes(list({ list: "none" })), []);
  assert.deepEqual(listNotes(list({ list: "unreadable" })), ["外面定时的清单读不懂，这里没列。"]);
  assert.deepEqual(listNotes(list({ wrong: 2, notListed: ["patrol:09", "patrol:15"] })),
    ["清单里有 2 样写错了，没列。", "铃叫到了清单上没有的时刻（patrol:09、patrol:15），清单可能没跟上。"]);
});

test("among the rows: one that is always there first, then by the interval, then by the time of day", () => {
  assert.deepEqual(outsidePlace(always(), zone), [0, -1, 0]);
  assert.deepEqual(outsidePlace(every(), zone), [0, 0, 180]);
  assert.deepEqual(outsidePlace(outside(), zone), [0, 1, 5.5 * 3_600_000]);
});

test("one that comes round many times a day is never green on the day's line, before its time is up or after", () => {
  const five = (nextAtUtc: string | null) => outsideRow(every({ when: { kind: "interval", everyMinutes: 5 }, state: "ran", atUtc: iso("2026-12-27T14:40:00"), lastGoodAtUtc: iso("2026-12-27T14:40:00"), nextAtUtc }), zone, now);
  for (const row of [five(iso("2026-12-27T14:45:00")), five(null)])
    assert.doesNotMatch(dotLook(row.ticks.find(tick => tick.look === "done")!.look, row.often), /role-green/);
  const daily = outsideRow(outside({ state: "ran", slots: [slot("2026-12-27T05:30:00", "ran", "2026-12-27T05:31:00")] }), zone, now);
  assert.match(dotLook(daily.ticks[0]!.look, daily.often), /role-green/);
});
