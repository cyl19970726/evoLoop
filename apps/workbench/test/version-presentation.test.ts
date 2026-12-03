import assert from "node:assert/strict";
import { test } from "node:test";
import { localMinute, shortLocalTime, versionView, NOT_REGISTERED, VERSION_UNREAD } from "../src/features/settings/versionPresentation.ts";

// The reader's time is the zone the process runs in; these tests read as a reader in Shanghai would (UTC+8), whatever the machine says.
process.env.TZ = "Asia/Shanghai";
const now = Date.parse("2026-11-20T00:00:00.000Z");
const thisYear = new Date().getFullYear();
import { versionLine, versionParts } from "../src/features/settings/VersionSection.tsx";

test("a missing commit reads 版本未读到, never an old value; links stay public", () => {
  const view = versionView({ commit: null, builtAt: null, startedAt: "2026-11-12T08:00:00.000Z" });
  assert.equal(view.readable, false); assert.equal(view.commit, VERSION_UNREAD); assert.equal(view.builtAt, VERSION_UNREAD);
  assert.ok(view.links.every(link => link.href.startsWith("https://github.com/")));
  assert.equal(versionView(null).startedAt, VERSION_UNREAD);
});
test("a read commit shows its first eight characters, as the menu entry does, and a commit link", () => {
  const view = versionView({ commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: "2026-11-12T03:10:00.000Z", startedAt: "2026-11-12T08:00:00.000Z" }, now);
  assert.equal(view.commit, "9a4020a5"); assert.equal(view.builtAt, "11-12 11:10 UTC+8"); assert.equal(view.startedAt, "11-12 16:00 UTC+8");
  assert.ok(view.links[0]!.href.endsWith("/commit/9a4020a5886be01b2d74fe850687ca7355b2d226"));
});
test("an answer that is not a version (no commit, no times, wrong types) reads as unread and never throws: the entry is in the menu of every page", () => {
  for (const odd of [{ items: [], nextCursor: null }, {}, { commit: 7, builtAt: {}, startedAt: 12 }, { commit: "", startedAt: "not a time" }] as unknown[]) {
    const view = versionView(odd as never);
    assert.deepEqual([view.readable, view.commit, view.builtAt, view.startedAt], [false, VERSION_UNREAD, VERSION_UNREAD, VERSION_UNREAD], JSON.stringify(odd));
    assert.equal(versionLine({ isPending: false, data: odd as never }), VERSION_UNREAD);
  }
  const noTimes = versionView({ commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: "x", startedAt: null } as never);
  assert.deepEqual([noTimes.readable, noTimes.builtAt, noTimes.startedAt], [true, NOT_REGISTERED, VERSION_UNREAD]);
});
test("the menu entry says the first eight characters of the commit and the build time, 正在读取 while unread", () => {
  assert.equal(versionLine({ isPending: true }), "正在读取");
  assert.equal(versionLine({ isPending: false, data: { commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: `${thisYear}-06-12T03:10:00.000Z`, startedAt: `${thisYear}-06-12T08:00:00.000Z` } }),
    "9a4020a5 · 构建 06-12 11:10 UTC+8", "the menu line and the section use one form: the reader's time with its zone");
  assert.equal(versionLine({ isPending: false, data: undefined }), VERSION_UNREAD);
  // A reread that failed over an earlier answer: the entry says unread, never the version from before.
  assert.equal(versionLine({ isPending: false, isError: true, data: { commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: "2026-11-12T03:10:00.000Z", startedAt: "2026-11-12T08:00:00.000Z" } }), VERSION_UNREAD);
});
test("a time is the reader's to the minute with its zone, the year only when it is not this year's", () => {
  assert.equal(localMinute("2026-11-09T03:00:00.000Z", now), "11-09 11:00 UTC+8");
  assert.equal(localMinute("2025-12-31T15:50:00.000Z", now), "2025-12-31 23:50 UTC+8", "another year's time says its year");
  assert.equal(localMinute("2025-12-31T16:10:00.000Z", now), "01-01 00:10 UTC+8", "the year is the reader's, not UTC's");
  assert.equal(localMinute("not a time", now), null); assert.equal(localMinute(12, now), null);
  for (const [zone, expected] of [["UTC", "11-09 03:00 UTC"], ["Asia/Kolkata", "11-09 08:30 UTC+5:30"], ["America/New_York", "11-08 22:00 UTC-5"]] as const) {
    process.env.TZ = zone;
    assert.equal(localMinute("2026-11-09T03:00:00.000Z", now), expected, zone);
  }
  process.env.TZ = "Asia/Shanghai";
});
test("the menu's build time is the section's string: one clock, one form; nothing to split while unread or unregistered; the whole line is the hint", () => {
  const data = { commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: `${thisYear}-06-12T03:10:00.000Z`, startedAt: `${thisYear}-06-12T08:00:00.000Z` };
  assert.deepEqual(versionParts({ isPending: false, data }), { commit: "9a4020a5", built: versionView(data).builtAt, full: "9a4020a5 · 构建 06-12 11:10 UTC+8" });
  assert.deepEqual(versionParts({ isPending: true }), { line: "正在读取", full: "正在读取" });
  assert.deepEqual(versionParts({ isPending: false, data: { ...data, builtAt: null } }), { line: `9a4020a5 · 构建 ${NOT_REGISTERED}`, full: `9a4020a5 · 构建 ${NOT_REGISTERED}` });
  assert.deepEqual(versionParts({ isPending: false, isError: true, data }), { line: VERSION_UNREAD, full: VERSION_UNREAD });
});
test("a build from another year: the menu writes its day with the zone, the hint and the section the whole time with the year", () => {
  const data = { commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: "2025-12-31T15:50:00.000Z", startedAt: "2026-01-02T08:00:00.000Z" };
  assert.equal(shortLocalTime(data.builtAt, now), "2025-12-31 UTC+8");
  assert.equal(shortLocalTime("2026-11-09T03:00:00.000Z", now), "11-09 11:00 UTC+8", "this year's keeps its minute");
  assert.equal(shortLocalTime("not a time", now), null);
  assert.deepEqual(versionParts({ isPending: false, data }, now), { commit: "9a4020a5", built: "2025-12-31 UTC+8", full: "9a4020a5 · 构建 2025-12-31 23:50 UTC+8" });
  assert.equal(versionView(data, now).builtAt, "2025-12-31 23:50 UTC+8", "the section keeps the minute");
});
