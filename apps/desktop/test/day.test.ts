import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ServiceError, UnreachableError, type Api } from "../src/main/api";
import { sources } from "../src/main/resources";
import { readClosings, readZone } from "../src/main/today";
import { clockTime, dayLabel, dayOf, endOf, everyMinute, headDate, midnightOf, readTime, shortDay, turned } from "../src/shared/day";

// This computer is somewhere else than the project: whatever is by its clock shows.
process.env.TZ = "America/Los_Angeles";

const zone = "Asia/Shanghai";
const says = (answer: unknown) => ({ read: async (path: string) => {
  assert.match(path, /^\/api\/projects\/[^/]+$/, "the zone is the project's to say, nothing else's");
  if (answer instanceof Error) throw answer;
  return answer;
} }) as unknown as Api;

test("the zone is the one written for the project; none written says none; an error and no answer say nothing", async () => {
  assert.equal(await readZone(says({ id: "p", timeZone: zone }), randomUUID()), zone);
  assert.equal(await readZone(says({ id: "p", timeZone: null }), randomUUID()), null);
  assert.equal(await readZone(says({ id: "p" }), randomUUID()), null, "a service from before it");
  assert.equal(await readZone(says({ id: "p", timeZone: "Nowhere/Else" }), randomUUID()), null, "a name this computer does not know");
  for (const [status, code] of [[401, "UNAUTHENTICATED"], [403, "FORBIDDEN"], [503, "RESULT_UNCONFIRMED"], [429, "BUSY"]] as const)
    await assert.rejects(readZone(says(new ServiceError(status, code, "不行。")), randomUUID()), ServiceError, code);
  await assert.rejects(readZone(says(new UnreachableError("no answer")), randomUUID()), UnreachableError);
});

test("the zone resource: an error is not an answer that none is written, whether or not anything was kept", async () => {
  const unsure = new ServiceError(503, "RESULT_UNCONFIRMED", "不知道。"), read = (answer: object | Error, kept?: { timeZone: string | null }) => sources.zone.read(says(answer), randomUUID(), "", kept);
  await assert.rejects(read(unsure, { timeZone: zone }), ServiceError);
  await assert.rejects(read(unsure), ServiceError);
  await assert.rejects(read(new UnreachableError("no answer")), UnreachableError);
  // What is counted by the day is not read by this computer's zone instead.
  await assert.rejects(sources.goalMap.read(says(unsure), randomUUID(), ""), ServiceError);
});

test("the goal map is asked for in the project's zone, this computer's only where none is written, and not at all with the project unread", async () => {
  const asked: string[] = [];
  const api = (timeZone: string | null | Error) => ({ read: async (path: string) => {
    if (/^\/api\/projects\/[^/]+$/.test(path)) { if (timeZone instanceof Error) throw timeZone; return { timeZone }; }
    asked.push(path);
    return {};
  } }) as unknown as Api;
  for (const name of ["goalMap", "milestones"] as const) {
    await sources[name].read(api(zone), randomUUID(), "");
    await sources[name].read(api(null), randomUUID(), "");
    await assert.rejects(sources[name].read(api(new UnreachableError("no answer")), randomUUID(), ""), UnreachableError);
  }
  assert.deepEqual(asked.map(path => path.split("timeZone=")[1]), ["Asia%2FShanghai", "America%2FLos_Angeles", "Asia%2FShanghai", "America%2FLos_Angeles"]);
});

test("what was closed today says by which zone it was counted, and is old when that is no longer the zone", async () => {
  const api = { read: async () => ({ items: [], cursor: 0, more: false }) } as unknown as Api, now = new Date("2026-12-23T08:00:00Z");
  const read = await readClosings(api, randomUUID(), zone, now);
  assert.deepEqual([read.day, read.zone], ["2026-12-23", zone]);
  assert.equal(turned(read, now, zone), false);
  // The same date in both places at that moment, but not the same day.
  assert.equal(dayOf(now, "Europe/Paris"), "2026-12-23");
  assert.equal(turned(read, now, "Europe/Paris"), true);
  assert.equal(turned(read, now, null), false, "with no zone heard of, nothing is made of it");
});

test("the day turns at the project's midnight: not at this computer's, and over the new year", () => {
  const read = { day: "2026-12-25", zone };
  // 15:59 and 16:01 in the project's zone: midnight passes here, and nothing changes.
  assert.deepEqual(["2026-12-25T07:59:00Z", "2026-12-25T08:01:00Z"].map(at => turned(read, at, zone)), [false, false]);
  assert.deepEqual(["2026-12-25T15:59:00Z", "2026-12-25T16:01:00Z"].map(at => turned(read, at, zone)), [false, true]);
  assert.deepEqual(["2026-12-31T15:59:00Z", "2026-12-31T16:01:00Z"].map(at => dayOf(at, zone)), ["2026-12-31", "2027-01-01"]);
  assert.match(headDate("2026-12-31T16:01:00Z", zone), /^1月1日/);
});

test("with the zone not heard of even once, no time is written by this computer's clock", () => {
  const at = "2026-12-23T16:30:00Z";
  assert.deepEqual([headDate(at, null), readTime(at, null, at), shortDay(at, null, at), clockTime(at, null)], ["", "", "", ""]);
});

test("beside a line in a list: the time today, 昨天, the day before that", () => {
  const now = "2026-12-23T16:30:00Z";
  assert.deepEqual([now, "2026-12-23T15:59:00Z", "2026-12-22T16:00:00Z", "2026-12-22T15:59:00Z"].map(at => shortDay(at, zone, now)), ["00:30", "昨天", "昨天", "12-22"]);
});

test("days and clock times are the zone's, not this computer's", () => {
  const at = "2026-12-23T16:30:00Z";
  assert.deepEqual([dayOf(at, zone), dayOf(at, "America/Los_Angeles")], ["2026-12-24", "2026-12-23"]);
  assert.equal(midnightOf(at, zone).toISOString(), "2026-12-23T16:00:00.000Z");
  assert.equal(readTime(at, zone, at), "00:30");
  assert.match(readTime("2026-12-22T16:30:00Z", zone, at), /^12月23日 00:30$/);
  assert.match(headDate(at, zone), /^12月24日/);
  // The clocks went forward at 2:00 that morning: midnight was still eight hours behind UTC.
  assert.equal(midnightOf("2027-03-14T20:00:00Z", "America/Los_Angeles").toISOString(), "2027-03-14T08:00:00.000Z");
});

test("past midnight the page notices within a minute, and reads from the new day", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.parse("2026-12-23T15:59:30Z") }); // 23:59:30 in the zone
  const asked: string[] = [];
  const api = { read: async (path: string) => { asked.push(path); return { items: [], cursor: 0, more: false }; } } as unknown as Api;
  let read = await readClosings(api, randomUUID(), zone);
  const seen: boolean[] = [], stop = everyMinute(now => seen.push(turned(read, now, zone)));
  assert.equal(read.day, "2026-12-23");
  t.mock.timers.tick(20_000);
  assert.deepEqual(seen, [], "nothing to look at yet");
  t.mock.timers.tick(40_000);
  assert.deepEqual(seen, [true]);
  read = await readClosings(api, randomUUID(), zone);
  t.mock.timers.tick(60_000);
  assert.deepEqual([read.day, seen], ["2026-12-24", [true, false]]);
  assert.match(asked[1]!, /from=2026-12-23T16%3A00%3A00\.000Z/);
  stop();
});

test("the line between two days says 今天, 昨天, or the date and weekday, by the project's zone", () => {
  // 00:30 on the 25th where the project is; still the 24th at this computer.
  const now = "2026-12-24T16:30:00Z";
  // The line keeps the date and nothing else; the word is found when it is drawn, so it turns at midnight.
  assert.equal(dayLabel("2026-12-25", zone, now), "今天");
  assert.equal(dayLabel("2026-12-24", zone, now), "昨天");
  assert.equal(dayLabel("2026-12-24", zone, "2026-12-25T16:30:00Z"), "12月24日周四");
  assert.equal(dayLabel("2026-12-23", zone, now), "12月23日周三");
  // A date is a date, however far the zone is from UTC.
  assert.equal(dayLabel("2026-12-23", "Pacific/Kiritimati", now), "12月23日周三");
  assert.equal(dayLabel("2026-12-24", null, now), "");
});

test("a day is over at the midnight that ends it in the zone, far zones and changed clocks among them", () => {
  const over = (day: string, at: string) => endOf(day, at).toISOString();
  assert.equal(over("2026-01-01", "Asia/Shanghai"), "2026-01-01T16:00:00.000Z");
  assert.deepEqual([over("2026-01-01", "Pacific/Kiritimati"), over("2026-01-01", "Etc/GMT+12")], ["2026-01-01T10:00:00.000Z", "2026-01-02T12:00:00.000Z"]);
  // A day of 23 hours: the clocks go forward in it.
  assert.equal(over("2026-03-08", "America/Los_Angeles"), "2026-03-09T07:00:00.000Z");
});
