import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Api } from "../src/main/api";
import { readClosings, readZone } from "../src/main/today";
import { dayOf, everyMinute, headDate, midnightOf, projectZone, readTime, shortDay, turned } from "../src/shared/day";

const zone = "Asia/Shanghai";
const schedule = (timezone: string, state = "active") => ({ state, revision: { timezone } });

test("the project's zone is the one its schedules agree on; otherwise this computer's", async () => {
  assert.equal(projectZone([schedule(zone), schedule(zone, "paused"), schedule("Europe/Paris", "stopped")]), zone);
  assert.equal(projectZone([schedule(zone), schedule("Europe/Paris")]), null, "they differ");
  assert.equal(projectZone([]), null);
  assert.equal(projectZone([schedule("Nowhere/Else")]), null, "a name this computer does not know");
  const api = { read: async () => [schedule(zone)] } as unknown as Api;
  assert.equal(await readZone(api, randomUUID()), zone);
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
