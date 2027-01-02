import assert from "node:assert/strict";
import { test } from "node:test";
import { shortTime } from "../src/shared/shanghaiTime.ts";

// The time a conversation writes, the one after 引用自 among them. The browser journeys date their entries with the moment they run,
// so only here is another day or another year looked at. `now` is given: no run depends on the day it is made.
test("the time of a message: today the clock, this year the day without the year, another year with it", () => {
  const now = Date.parse("2027-01-02T08:00:00Z");
  assert.equal(shortTime("2027-01-02T00:30:00Z", now), "08:30");
  assert.equal(shortTime("2027-01-01T14:49:00Z", now), "昨天 22:49");
  assert.equal(shortTime("2026-12-31T14:49:00Z", now), "2026-12-31 22:49");
  assert.equal(shortTime("2026-11-01T12:00:00Z", now), "2026-11-01 20:00");
  assert.equal(shortTime("2026-11-01T12:00:00Z", Date.parse("2026-12-20T08:00:00Z")), "11-01 20:00");
  // The year is the one it is in Shanghai, not the one of the instant as written.
  assert.equal(shortTime("2026-12-31T16:30:00Z", Date.parse("2027-01-10T08:00:00Z")), "01-01 00:30");
  assert.equal(shortTime("2026-11-01T12:00:00Z", Date.parse("2026-12-31T16:30:00Z")), "2026-11-01 20:00");
});
