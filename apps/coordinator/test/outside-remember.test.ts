// What of the outside is written down and what is told (docs/architecture/outside-schedules.md, 记得住): the rules alone, without a database.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OutsideKnown, OutsideRun } from "@evoloop/adapter-postgres/outside-schedules";
import type { OutsideRoutine, OutsideSlot } from "@evoloop/contracts/routine-health";
import { buildAlert } from "../src/ops-alerts/message.js";
import { ranSince, toWrite, unseen, verdict as verdictOf, withHistory } from "../src/outside-schedules/remember.js";
import { trouble, type Trouble } from "../src/outside-schedules/trouble.js";

const at = (text: string) => Date.parse(`2026-12-${text}Z`), iso = (text: string) => new Date(at(text)).toISOString();
const daily = { kind: "daily", localTime: "05:30", timezone: "UTC" } as const, every = (everyMinutes: number) => ({ kind: "interval", everyMinutes }) as const, always = { kind: "always" } as const;
const slot = (due: string, state: OutsideSlot["state"], seen: string | null = null): OutsideSlot => ({ expectedAtUtc: iso(due), state, atUtc: seen && iso(seen) });
const item = (when: OutsideRoutine["when"], state: OutsideRoutine["state"], more: Partial<OutsideRoutine> = {}): OutsideRoutine => ({ id: "one", title: "每天备份", keeper: "值守", when, lateMinutes: 60, state, why: null,
  atUtc: null, lastGoodAtUtc: null, missedSinceUtc: null, program: null, nextAtUtc: null, slots: [], ...more });
const run = (due: string, state: OutsideRun["state"], seen: string | null = null, found = due): OutsideRun => ({ scheduleId: "one", dueAt: iso(due), state, seenAt: seen && iso(seen), foundAt: iso(found) });
const known = (since: string, ...runs: OutsideRun[]): OutsideKnown => {
  const well = runs.findIndex(({ state }) => state !== "missed" && state !== "failed"), bad = well < 0 ? runs : runs.slice(0, well);
  return { since: at(since), runs, badSince: bad.map(({ foundAt }) => foundAt).filter(found => Date.parse(found) >= at(since)).sort()[0] ?? null };
};
/** Looked at all the time, if nothing else is said. */
const verdict = (of: OutsideRoutine, on: Parameters<typeof verdictOf>[1], now: number, lookingSince = 0) => verdictOf(of, on, now, lookingSince);
const brief = (runs: OutsideRun[]) => runs.map(({ dueAt, state }) => [dueAt.slice(8, 16), state]);

test("each time a daily one was due is written once, from when the service began to look, and again only when it went another way", () => {
  const slots = [slot("25T05:30:00", "ran", "25T05:33:00"), slot("26T05:30:00", "missed"), slot("27T05:30:00", "ran", "27T05:33:00"), slot("28T05:30:00", "waiting")], backup = item(daily, "ran", { slots });
  assert.deepEqual(brief(toWrite(backup, known("26T00:00:00"), at("28T06:00:00"))), [["26T05:30", "missed"], ["27T05:30", "ran"]]);
  assert.deepEqual(toWrite(backup, known("26T00:00:00", run("27T05:30:00", "ran"), run("26T05:30:00", "missed")), at("28T06:00:00")), []);
  assert.deepEqual(brief(toWrite(backup, known("26T00:00:00", run("27T05:30:00", "missed"), run("26T05:30:00", "missed")), at("28T06:00:00"))), [["27T05:30", "ran"]]);
  assert.deepEqual(toWrite(item(daily, "unknown", { why: "muted", slots: [slot("27T05:30:00", "unknown")] }), known("26T00:00:00"), at("28T06:00:00")), []);
});

test("one with an interval: every run of a slow one, only the changes of a quick one, and one row for a run whose file moves several times", () => {
  const disk = (seen: string, state: OutsideRoutine["state"] = "seen", more: Partial<OutsideRoutine> = {}) => item(every(180), state, { atUtc: iso(seen), ...more });
  assert.deepEqual(brief(toWrite(disk("27T09:10:00"), known("27T08:00:00"), at("27T09:11:00"))), [["27T09:10", "seen"]]);
  assert.deepEqual(toWrite(disk("27T07:10:00"), known("27T08:00:00"), at("27T09:11:00")), [], "from before the service looked");
  assert.deepEqual(toWrite(disk("27T09:12:00"), known("27T08:00:00", run("27T09:10:00", "seen")), at("27T09:13:00")), []);
  assert.deepEqual(brief(toWrite(disk("27T09:12:00", "failed"), known("27T08:00:00", run("27T09:10:00", "seen")), at("27T09:13:00"))), [["27T09:10", "failed"]]);
  assert.deepEqual(brief(toWrite(disk("27T12:10:00"), known("27T08:00:00", run("27T09:10:00", "seen")), at("27T12:11:00"))), [["27T12:10", "seen"]]);
  const silent = disk("27T09:10:00", "missed", { missedSinceUtc: iso("27T12:10:00") });
  assert.deepEqual(brief(toWrite(silent, known("27T08:00:00", run("27T09:10:00", "seen")), at("27T13:11:00"))), [["27T12:10", "missed"]]);
  assert.deepEqual(toWrite(silent, known("27T10:00:00"), at("27T13:11:00")), [], "the service has not looked for a whole round");
  assert.deepEqual(toWrite(silent, known("27T08:00:00", run("27T12:10:00", "missed")), at("27T13:11:00")), []);
  assert.deepEqual(brief(toWrite(disk("27T13:30:00"), known("27T08:00:00", run("27T12:10:00", "missed")), at("27T13:31:00"))), [["27T13:30", "seen"]], "what ran after a miss is a run of its own");

  const bell = (seen: string, state: OutsideRoutine["state"] = "seen", more: Partial<OutsideRoutine> = {}) => item(every(1), state, { lateMinutes: 4, atUtc: iso(seen), ...more });
  assert.deepEqual(toWrite(bell("27T09:10:00"), known("27T08:00:00", run("27T08:01:00", "seen")), at("27T09:10:30")), []);
  assert.deepEqual(brief(toWrite(bell("27T09:10:00", "missed", { missedSinceUtc: iso("27T09:11:00") }), known("27T08:00:00", run("27T08:01:00", "seen")), at("27T09:16:00"))), [["27T09:11", "missed"]]);
  const door = (state: OutsideRoutine["state"], more: Partial<OutsideRoutine> = {}) => item(always, state, { lateMinutes: 5, ...more });
  assert.deepEqual(brief(toWrite(door("running"), known("27T08:00:00"), at("27T09:00:00"))), [["27T09:00", "running"]]);
  assert.deepEqual(toWrite(door("running"), known("27T08:00:00", run("27T08:00:00", "running")), at("27T09:00:00")), []);
  assert.deepEqual(toWrite(door("unknown", { why: "gone" }), known("27T08:00:00", run("27T08:00:00", "running")), at("27T09:00:00")), []);
});

test("nothing counts against the round in which the service began to look", () => {
  const missed = item(daily, "missed", { slots: [slot("26T05:30:00", "missed"), slot("27T05:30:00", "missed")], missedSinceUtc: iso("26T05:30:00") });
  assert.equal(verdict(missed, known("27T06:00:00"), at("27T07:00:00")), null);
  assert.deepEqual(verdict(missed, known("26T12:00:00"), at("27T06:35:00")), { bad: "missed", dueAt: iso("27T05:30:00"), foundAt: iso("27T06:35:00"), afterwards: false }, "the first that counts, not the first there was");
  const disk = item(every(180), "missed", { atUtc: iso("26T00:00:00"), missedSinceUtc: iso("26T03:00:00") });
  assert.equal(verdict(disk, known("27T06:00:00"), at("27T10:00:00")), null);
  assert.equal(verdict(disk, known("27T06:00:00"), at("27T10:00:01"))?.bad, "missed");
  assert.equal(verdict(item(every(180), "failed", { atUtc: iso("27T05:00:00") }), known("27T06:00:00"), at("27T06:01:00")), null);
  assert.equal(verdict(item(every(180), "failed", { atUtc: iso("27T07:00:00") }), known("27T06:00:00"), at("27T07:01:00"))?.bad, "failed");
});

test("worked out afterwards is only what nobody looked at when it could first be told; when it was found stays what was written down", () => {
  const missed = item(daily, "missed", { slots: [slot("27T05:30:00", "missed")], missedSinceUtc: iso("27T05:30:00") }), on = known("20T00:00:00");
  const said = (what: OutsideRoutine, now: string, lookingSince: string, of = on) => { const it = verdict(what, of, at(now), at(lookingSince)); assert.ok(it?.bad); return [it.bad, it.foundAt, it.afterwards]; };
  assert.deepEqual(said(missed, "27T06:31:00", "20T00:00:00"), ["missed", iso("27T06:31:00"), false]);
  assert.deepEqual(said(missed, "27T09:00:00", "27T09:00:00"), ["missed", iso("27T09:00:00"), true], "the computer slept");
  assert.deepEqual(said(missed, "27T06:35:00", "27T06:35:00"), ["missed", iso("27T06:35:00"), false], "the service started anew just then: a few minutes are nothing");
  assert.deepEqual(said(missed, "27T09:00:00", "20T00:00:00"), ["missed", iso("27T09:00:00"), false], "somebody looked all the time: it was less late before, and the list says otherwise now");
  assert.deepEqual(said(missed, "27T20:00:00", "27T20:00:00", known("20T00:00:00", run("27T05:30:00", "missed", null, "27T06:31:00"))), ["missed", iso("27T06:31:00"), false], "found in time, and told when the alerts were switched on");
  // It took an hour and a half and then went wrong: found at once.
  const failed = item(daily, "failed", { atUtc: iso("27T06:59:00"), slots: [slot("27T05:30:00", "failed", "27T06:59:00")] });
  assert.deepEqual(said(failed, "27T07:00:00", "20T00:00:00"), ["failed", iso("27T07:00:00"), false]); assert.deepEqual(said(failed, "27T07:00:00", "27T07:00:00"), ["failed", iso("27T07:00:00"), false]); assert.deepEqual(said(failed, "27T09:00:00", "27T09:00:00"), ["failed", iso("27T09:00:00"), true]);
});

test("it is over only with a run that came after the alert, whatever the state is now", () => {
  const backup = (seen: string | null) => item(daily, "ran", { atUtc: seen && iso(seen) }), told = { dueAt: iso("27T05:30:00"), lastRunAt: iso("26T05:33:00") };
  assert.deepEqual([backup("26T05:33:00"), backup(null), backup("27T05:29:59"), backup("27T07:30:00")].map(one => ranSince(one, told)), [false, false, false, true]);
  // What went wrong did run: it is the one after it that counts.
  const disk = (seen: string) => item(every(180), "seen", { atUtc: iso(seen) }), failed = { dueAt: iso("27T01:00:00"), lastRunAt: iso("27T01:00:00") };
  assert.deepEqual([ranSince(disk("27T01:00:00"), failed), ranSince(disk("27T04:00:00"), failed)], [false, true]);
  assert.equal(ranSince(backup("27T07:30:00"), { dueAt: iso("27T05:30:00"), lastRunAt: null }), true);
  assert.deepEqual([ranSince(item(always, "running"), told), ranSince(item(always, "unknown", { why: "gone" }), told)], [true, false]);
});

test("a run that went wrong stays that when it is seen once without what the timers say of its end", () => {
  // Its file moves with every run, also when each goes wrong: what the timers do not say is no news, and what they say is.
  const ring = item(every(1), "seen", { atUtc: iso("27T01:05:00") }), bad = known("20T00:00:00", run("27T01:00:00", "failed", "27T01:00:00")), now5 = at("27T01:05:30");
  assert.deepEqual([toWrite(ring, { ...bad, silent: true }, now5), verdict(ring, { ...bad, silent: true }, now5)], [[], null]);
  assert.deepEqual([brief(toWrite(ring, bad, now5)), verdict(ring, bad, now5)], [[["27T01:05", "seen"]], { bad: null, how: "seen" }]);
  const good = known("20T00:00:00", run("27T01:00:00", "missed")); assert.deepEqual(verdict(ring, { ...good, silent: true }, now5), { bad: null, how: "seen" }, "after a miss, that it moved is news");
  assert.equal(verdict(item(every(180), "seen", { atUtc: iso("27T01:00:00") }), bad, now5), null, "the same run");
  const on = known("20T00:00:00", run("27T01:00:00", "failed", "27T01:00:00")), again = (seen: string) => item(every(180), "seen", { atUtc: iso(seen) });
  assert.deepEqual(toWrite(again("27T01:00:00"), on, at("27T01:02:00")), []); assert.deepEqual(brief(toWrite(again("27T01:03:00"), on, at("27T01:04:00"))), [["27T01:00", "seen"]], "it moved again: the run went on");
  const daily1 = item(daily, "seen", { atUtc: iso("27T05:33:00"), slots: [slot("27T05:30:00", "seen", "27T05:33:00")] }), before = run("27T05:30:00", "failed", "27T05:33:00");
  assert.deepEqual(toWrite(daily1, known("20T00:00:00", before), at("27T06:00:00")), []); assert.equal(withHistory(daily1, [before]).slots[0]!.state, "failed");
  const yesterday = known("20T00:00:00", run("26T05:30:00", "failed", "26T05:33:00"));
  assert.deepEqual([toWrite(daily1, { ...yesterday, silent: true }, at("27T06:00:00")), verdict(daily1, { ...yesterday, silent: true }, at("27T06:00:00"))], [[], null], "today's too: how it ended nobody said");
  assert.deepEqual(brief(toWrite(daily1, yesterday, at("27T06:00:00"))), [["27T05:30", "seen"]]);
  assert.equal(withHistory(daily1, [run("27T05:30:00", "failed", "27T05:31:00")]).slots[0]!.state, "seen");
});

test("it goes well again when that can be seen, and a program that runs says nothing yet, but of one that is always there and of one that hangs", () => {
  const on = known("20T00:00:00"), now = at("27T12:00:00");
  assert.deepEqual(verdict(item(daily, "ran", { slots: [slot("26T05:30:00", "missed"), slot("27T05:30:00", "ran")] }), on, now), { bad: null, how: "ran" });
  assert.deepEqual(verdict(item(every(180), "seen", { atUtc: iso("27T11:00:00") }), on, now), { bad: null, how: "seen" });
  assert.deepEqual(verdict(item(always, "running"), on, now), { bad: null, how: "running" });
  assert.equal(verdict(item(always, "unknown", { why: "gone" }), on, now), null);
  assert.equal(verdict(item(daily, "running", { slots: [slot("26T05:30:00", "ran"), slot("27T05:30:00", "running")] }), on, at("27T06:00:00")), null);
  assert.equal(verdict(item(daily, "running", { slots: [slot("26T05:30:00", "failed"), slot("27T05:30:00", "running")] }), on, at("27T06:00:00")), null);
  // It runs, and the time by which something should have come of it is over: it may hang, and that is a miss until something comes.
  const hangs = item(daily, "running", { slots: [slot("26T05:30:00", "ran"), slot("27T05:30:00", "running")] });
  assert.equal(verdict(hangs, on, at("27T06:29:59")), null); assert.deepEqual(verdict(hangs, on, at("27T06:30:00")), { bad: "missed", dueAt: iso("27T05:30:00"), foundAt: iso("27T06:30:00"), afterwards: false });
  assert.deepEqual(brief(toWrite(hangs, on, at("27T06:30:00"))), [["26T05:30", "ran"], ["27T05:30", "missed"]]);
  assert.deepEqual(toWrite(hangs, known("20T00:00:00", run("27T05:30:00", "missed"), run("26T05:30:00", "ran")), at("27T06:31:00")), []);
  assert.deepEqual(withHistory(hangs, [run("27T05:30:00", "missed")]).slots.at(-1)!.state, "running", "on the page it runs");
  assert.equal(verdict(item(daily, "running", { slots: [slot("27T05:30:00", "running", "27T06:20:00")] }), on, at("27T07:00:00")), null, "something moved since it was due");
  const both = verdict(item(daily, "running", { slots: [slot("26T05:30:00", "missed"), slot("27T05:30:00", "running")] }), on, at("27T07:00:00"));
  assert.equal(both?.bad && both.dueAt, iso("26T05:30:00"), "the first that nothing came of");
  // It was put at another time, or at another distance, just before: nobody could wait for it at a time that the list did not say.
  const listed = (when: string) => ({ ...on, listedAt: at(when) });
  assert.deepEqual([verdict(hangs, listed("27T06:00:00"), at("27T07:00:00")), brief(toWrite(hangs, listed("27T06:00:00"), at("27T07:00:00")))], [null, [["26T05:30", "ran"]]]); assert.ok(verdict(hangs, listed("27T05:30:00"), at("27T06:30:00"))?.bad);
  const disk = item(every(180), "running", { atUtc: iso("27T05:00:00") });
  assert.deepEqual([verdict(disk, listed("27T07:00:00"), at("27T11:00:00")), toWrite(disk, listed("27T07:00:00"), at("27T11:00:00"))], [null, []]); assert.ok(verdict(disk, listed("27T07:00:00"), at("27T11:00:01"))?.bad);
  assert.equal(verdict(disk, on, at("27T09:00:00")), null);
  assert.deepEqual(verdict(disk, on, at("27T09:00:01")), { bad: "missed", dueAt: iso("27T08:00:00"), foundAt: iso("27T09:00:01"), afterwards: false });
  assert.deepEqual(brief(toWrite(disk, on, at("27T09:00:01"))), [["27T08:00", "missed"]]); assert.deepEqual(toWrite(disk, known("20T00:00:00", run("27T08:00:00", "missed")), at("27T09:01:00")), []); assert.deepEqual(toWrite(disk, on, at("27T09:00:00")), []);
});

test("out of sight: told where a miss would have been said by now, and after five minutes at least", () => {
  const door = item(always, "unknown", { why: "unreadable", lateMinutes: 5 }), backup = item(daily, "unknown", { why: "unreadable" }), on = known("20T00:00:00");
  const blind = (since: string, sawAt: string | null = null) => ({ since: at(since), sawAt: sawAt && at(sawAt) }) as { since: number; sawAt: number | null };
  assert.equal(unseen(door, on, at("27T12:04:59"), blind("27T12:00:00")), false); assert.equal(unseen(door, on, at("27T12:05:00"), blind("27T12:00:00")), true);
  // Of a daily one the clock decides, and not how long it was out of sight.
  assert.equal(unseen(backup, on, at("28T06:29:59"), blind("27T12:00:00", "27T11:59:00")), false); assert.equal(unseen(backup, on, at("28T06:30:00"), blind("27T12:00:00", "27T11:59:00")), true);
  assert.equal(unseen(backup, on, at("28T06:31:00"), blind("28T06:28:00", "28T06:27:00")), false, "one reading or two that did not come back"); assert.equal(unseen(backup, on, at("28T06:33:00"), blind("28T06:28:00", "28T06:27:00")), true);
  assert.equal(unseen(backup, on, at("28T20:00:00"), blind("28T12:00:00", "28T11:59:00")), false, "it could be seen after that time was late, and tomorrow has not come");
  assert.equal(unseen(backup, known("20T00:00:00", run("28T05:30:00", "ran")), at("28T20:00:00"), blind("28T12:00:00")), false); assert.equal(unseen(backup, on, at("28T20:00:00"), blind("28T12:00:00")), true, "the service was not there then");
  assert.equal(unseen(backup, known("28T05:31:00"), at("28T20:00:00"), blind("28T05:31:00")), false, "put on the list after today's time"); assert.equal(unseen(backup, known("28T05:29:00"), at("28T20:00:00"), blind("28T05:31:00")), true);
  // With an interval a whole round and its lateness, however the last run was.
  const disk = item(every(180), "unknown", { why: "unreadable", lateMinutes: 30 }), bell = item(every(1), "unknown", { why: "unreadable", lateMinutes: 4 });
  assert.equal(unseen(disk, on, at("27T15:29:59"), blind("27T12:00:00")), false); assert.equal(unseen(disk, on, at("27T15:30:00"), blind("27T12:00:00")), true);
  assert.equal(unseen(bell, on, at("27T12:04:59"), blind("27T12:00:00")), false); assert.equal(unseen(bell, known("20T00:00:00", run("20T01:00:00", "seen")), at("27T12:05:00"), blind("27T12:00:00")), true);
  const half = item(every(30), "unknown", { why: "unreadable", lateMinutes: 4 });
  assert.equal(unseen(half, known("20T00:00:00", run("20T01:00:00", "seen")), at("27T12:33:59"), blind("27T12:00:00")), false, "only its changes are written down: the last one says nothing"); assert.equal(unseen(half, on, at("27T12:34:00"), blind("27T12:00:00")), true);
  // A service that started anew: had it been readable after the round that followed its last run, that would be written down.
  const ran = known("20T00:00:00", run("27T03:00:00", "seen", "27T03:00:00"));
  assert.equal(unseen(disk, ran, at("27T09:59:59"), blind("27T09:50:00")), false); assert.equal(unseen(disk, ran, at("27T10:00:00"), blind("27T09:50:00")), true);
  assert.equal(unseen(disk, known("20T00:00:00", run("27T03:00:00", "missed", "26T23:00:00")), at("27T10:00:00"), blind("27T09:50:00")), false, "a miss stays the same row as long as it lasts");
  assert.equal(unseen(disk, known("27T08:00:00", run("27T03:00:00", "seen")), at("27T10:00:00"), blind("27T09:50:00")), false, "put on the list again since");
  assert.equal(verdict(door, on, at("27T12:05:00")), null, "and it is no miss");
});

test("what was written down fills what can no longer be read; what can be read wins, but a miss does not", () => {
  const now = item(daily, "ran", { slots: [slot("26T05:30:00", "missed"), slot("27T05:30:00", "ran", "27T05:33:00"), slot("28T05:30:00", "waiting")] });
  const with7 = withHistory(now, [run("27T05:30:00", "failed"), run("26T05:30:00", "ran", "26T08:00:00"), run("25T05:30:00", "failed")]);
  assert.deepEqual(with7.slots.map(({ expectedAtUtc, state, atUtc }) => [expectedAtUtc.slice(8, 10), state, atUtc]), [["25", "failed", null], ["26", "ran", iso("26T08:00:00")], ["27", "ran", iso("27T05:33:00")], ["28", "waiting", null]]);
});

test("the words: which one, when it was due, when it was found, who looks after it; never a miss where nobody knows", () => {
  const say = (details: Parameters<typeof buildAlert>[0]["details"], event: "opened" | "resolved" = "opened", kind: "outside_schedule" | "outside_list" = "outside_schedule") =>
    buildAlert({ projectId: "p", key: "outside:one:1", kind, event, openedAt: iso("27T06:31:00"), resolvedAt: event === "resolved" ? iso("27T08:31:00") : null, details });
  const one = { title: "每天备份", keeper: "值守", when: daily, lateMinutes: 60, dueAt: iso("27T05:30:00"), foundAt: iso("27T06:31:00") }, missed = say({ ...one, run: "missed" });
  assert.equal(missed.text, "【evoLoop 告警】“每天备份”该跑没跑：2026-12-27T05:30:00.000Z 那一次过了 60 分钟还没有结果，2026-12-27T06:31:00.000Z 发现。归值守管。");
  assert.deepEqual([missed.key, missed.event, missed.facts.dueAt, missed.facts.foundAt], ["outside:one:1", "opened", one.dueAt, one.foundAt]);
  assert.match(say({ ...one, run: "missed", afterwards: true }).text, /当时没看到，这是后来补算的。/);
  assert.match(say({ ...one, run: "missed", when: every(180), stillRunning: true }).text, /每 180 分钟一次，.*它的程序还在跑，可能卡住了。/);
  assert.match(say({ ...one, run: "failed" }).text, /没跑成：2026-12-27T05:30:00.000Z 那一次/);
  assert.match(say({ ...one, run: "missed", when: always }).text, /的程序不在了：从 2026-12-27T05:30/);
  const blind = { run: "unseen", ids: ["one"], titles: ["甲群的门铃"], keepers: ["值守"], foundAt: one.foundAt } as const, both = { ...blind, ids: ["one", "two"], titles: ["甲群的门铃", "乙群的门铃"], keepers: ["值守", "统筹"] };
  assert.equal(say(both as never).text, "【evoLoop 告警】看不到了，不知道它们跑没跑：“甲群的门铃”、“乙群的门铃”，共 2 样，读的是同一个地方（2026-12-27T06:31:00.000Z 发现）。文件没了、没装上、系统的定时不回话，都会这样。归值守、统筹管。");
  assert.match(say(blind as never).text, /不知道它跑没跑：“甲群的门铃”（/);
  for (const event of ["opened", "resolved"] as const) for (const ended of ["visible", "unlisted"] as const) assert.doesNotMatch(say({ ...both, ended } as never, event).text, /漏|没跑成|该跑没跑|恢复|跑成了|null|undefined/);
  assert.match(say({ ...one, run: "missed", ended: "ran" }, "resolved").text, /又跑成了，共 2 小时 0 分钟/);
  assert.match(say({ ...one, run: "failed", ended: "seen" }, "resolved").text, /成没成看不出来/);
  assert.doesNotMatch(say({ ...one, run: "missed", ended: "unlisted" }, "resolved").text, /恢复|跑成了/);
  assert.match(say({ notListed: ["todo:1030"], foundAt: one.foundAt }, "opened", "outside_list").text, /清单没跟上.*todo:1030.*归统筹管/);
  assert.match(say({ unreadable: true, foundAt: one.foundAt }, "opened", "outside_list").text, /读不懂了.*没人看着/);
  assert.match(say({ wrong: 2, foundAt: one.foundAt }, "opened", "outside_list").text, /有 2 样写错了.*这几样没人看着/);
  for (const [cause, words] of [[{ unreadable: true }, /又读得懂了/], [{ wrong: 2 }, /写错的改好了/], [{ notListed: ["todo:1030", "todo:1130"] }, /todo:1030、todo:1130 .*对上了/]] as const) assert.match(say({ ...cause, ended: "fits" } as never, "resolved", "outside_list").text, words);
});

test("wrong since the first time that it was, whatever it is now, until it is seen to go well", () => {
  const missed = run("26T05:30:00", "missed", null, "26T06:31:00"), failed = run("27T05:30:00", "failed", "27T05:32:00", "27T05:33:00"), now = at("27T08:00:00");
  const look = (what: OutsideRoutine, on: OutsideKnown, before: Trouble | null | undefined, of: { out?: boolean; unseen?: boolean } = {}) => trouble({ item: what, said: of.out ? null : verdict(what, on, now), inSight: !of.out, unseen: of.unseen ?? false }, on, { kept: before }, now);
  const bad = item(daily, "failed", { atUtc: iso("27T05:32:00"), slots: [slot("26T05:30:00", "missed"), slot("27T05:30:00", "failed", "27T05:32:00")] });
  const is: Trouble = { what: "failed", dueAt: iso("27T05:30:00"), since: iso("26T06:31:00"), lastRunAt: iso("27T05:32:00") };
  assert.deepEqual(look(bad, known("20T00:00:00", failed, missed), undefined), is, "from the rows, when nobody remembers");
  assert.equal(look(bad, known("20T00:00:00", failed, missed), null)?.since, iso("27T05:33:00"), "it was in order a moment ago, though the row of that run says now that it went wrong");
  assert.deepEqual(look(bad, known("20T00:00:00", failed, run("26T05:30:00", "ran"), run("25T05:30:00", "missed", null, "25T06:31:00")), undefined)?.since, iso("27T05:33:00"), "it went well in between");
  assert.equal(look(bad, known("26T12:00:00", failed, missed), undefined)?.since, iso("27T05:33:00"), "what was there before it was put on the list again does not count");
  assert.equal(look(bad, known("20T00:00:00", failed), { ...is, what: "unseen", since: iso("27T04:00:00") })?.since, iso("27T04:00:00"), "out of sight before");
  // Nobody can say: what is known stays, out of sight or not.
  const on = known("20T00:00:00", failed, missed), nothing = item(daily, "unknown", { why: "nothing_yet" });
  assert.deepEqual([look(nothing, on, undefined, { out: true, unseen: true }), look(nothing, on, is)], [is, is]);
  assert.deepEqual([look(item(daily, "ran", { atUtc: iso("25T05:31:00") }), on, is), look(item(daily, "ran", { atUtc: iso("27T07:30:00") }), on, is)], [is, null], "only a run after it settles it");
  // Out of sight, and nothing known against it.
  const door = item(always, "unknown", { why: "unreadable" }), fine = known("20T00:00:00", run("26T05:30:00", "running")), blind: Trouble = { what: "unseen", dueAt: null, since: iso(new Date(now).toISOString().slice(8, 19)), lastRunAt: null };
  assert.deepEqual([look(door, fine, null, { out: true }), look(door, fine, null, { out: true, unseen: true })], [null, blind]);
  const longer = { ...blind, since: iso("27T06:00:00") }; assert.deepEqual(look(door, fine, longer, { out: true }), longer, "after a start it is not yet long enough to be told anew");
  assert.deepEqual([look(item(always, "unknown", { why: "gone" }), fine, longer), look(item(always, "unknown", { why: "gone" }), fine, null)], [{ ...longer, what: "missed" }, null]);
  assert.deepEqual([look(item(always, "running"), fine, longer), look(item(always, "unknown", { why: "unreadable" }), fine, null)], [null, null]);
  // It can be read again and does not say yet how it goes; nor does a run from before, which is only read now.
  const unknown = item(daily, "unknown", { why: "list_changed" }), hid: Trouble = { ...blind, since: iso("27T06:31:00") };
  assert.deepEqual([look(unknown, known("20T00:00:00"), hid), look(unknown, known("20T00:00:00", run("26T05:30:00", "ran", "26T09:00:00", "27T07:00:00")), hid)], [hid, hid]);
  assert.equal(look(unknown, known("20T00:00:00", run("27T05:30:00", "ran", "27T05:31:00", "27T07:00:00")), hid), null, "that is the one nobody could see");
  // What an alert says that is still open, for a service that starts anew: the row was written over when it was run again, and went wrong again.
  const told = (of: Partial<Trouble>, on: OutsideKnown, what = bad) => trouble({ item: what, said: verdict(what, on, now, now), inSight: true, unseen: false }, on, { told: [{ what: "missed", dueAt: iso("26T05:30:00"), since: iso("26T06:31:00"), lastRunAt: iso("25T05:31:00"), ...of }] }, now);
  assert.deepEqual(told({}, known("20T00:00:00", failed)), is);
  assert.equal(told({}, known("20T00:00:00", failed, run("26T05:30:00", "ran", "26T07:00:00")))?.since, iso("27T05:33:00"), "nobody ended it, though it went well afterwards");
  assert.equal(told({}, known("20T00:00:00", failed, run("25T05:30:00", "ran", "25T05:31:00")))?.since, iso("26T06:31:00"), "it went well before");
  assert.equal(told({ lastRunAt: null }, known("20T00:00:00", failed, run("25T05:30:00", "ran", "25T05:31:00")))?.since, iso("26T06:31:00"), "before it was due, though nobody knew of any run");
  assert.equal(told({ dueAt: iso("26T05:30:00"), lastRunAt: iso("26T05:40:00") }, known("20T00:00:00", failed, run("26T05:30:00", "seen", "26T05:40:00")))?.since, iso("26T06:31:00"), "the same run");
  assert.equal(look(bad, known("20T00:00:00", failed, run("26T05:30:00", "ran", "26T07:00:00")), { ...is, what: "missed", dueAt: iso("25T05:30:00"), since: iso("25T06:31:00"), lastRunAt: null })?.since, iso("27T05:33:00"), "it went well while nobody looked");
});
