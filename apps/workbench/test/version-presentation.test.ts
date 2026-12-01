import assert from "node:assert/strict";
import { test } from "node:test";
import { versionView, NOT_REGISTERED, VERSION_UNREAD } from "../src/features/settings/versionPresentation.ts";
import { versionLine } from "../src/features/settings/VersionSection.tsx";

test("a missing commit reads 版本未读到, never an old value; links stay public", () => {
  const view = versionView({ commit: null, builtAt: null, startedAt: "2026-11-12T08:00:00.000Z" });
  assert.equal(view.readable, false); assert.equal(view.commit, VERSION_UNREAD); assert.equal(view.builtAt, VERSION_UNREAD);
  assert.ok(view.links.every(link => link.href.startsWith("https://github.com/")));
  assert.equal(versionView(null).startedAt, VERSION_UNREAD);
});
test("a read commit shows its first eight characters, as the menu entry does, and a commit link", () => {
  const view = versionView({ commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: "2026-11-12T03:10:00.000Z", startedAt: "2026-11-12T08:00:00.000Z" });
  assert.equal(view.commit, "9a4020a5"); assert.equal(view.builtAt, "2026-11-12 03:10 UTC");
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
  assert.equal(versionLine({ isPending: false, data: { commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: "2026-11-12T03:10:00.000Z", startedAt: "2026-11-12T08:00:00.000Z" } }), "9a4020a5 · 构建 2026-11-12 03:10 UTC");
  assert.equal(versionLine({ isPending: false, data: undefined }), VERSION_UNREAD);
  // A reread that failed over an earlier answer: the entry says unread, never the version from before.
  assert.equal(versionLine({ isPending: false, isError: true, data: { commit: "9a4020a5886be01b2d74fe850687ca7355b2d226", builtAt: "2026-11-12T03:10:00.000Z", startedAt: "2026-11-12T08:00:00.000Z" } }), VERSION_UNREAD);
});
