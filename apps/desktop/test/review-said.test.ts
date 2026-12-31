/** What is said of another AI looking at what was changed (board 146): on the strip, and as a line of the conversation. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OwnSessionReviewBrief } from "@evoloop/contracts/own-session-review";
import { lookedAtWork } from "../src/renderer/pages/agent/looked";
import { reviewNote } from "../src/renderer/pages/session/useReviewNotes";

const done: OwnSessionReviewBrief = { id: "r1", state: "done", by: { model: "k", name: "Kimi" }, startedAt: "2026-01-01T08:00:00Z", endedAt: "2026-01-01T08:03:00Z", found: 3, open: 3, changedSince: 0 };

test("the strip: one under way is said, and found places only while they are the owner's to answer", () => {
  assert.equal(lookedAtWork(undefined), null);
  assert.equal(lookedAtWork({ ...done, state: "waiting", endedAt: null })?.doing, "等 Kimi 来审");
  assert.equal(lookedAtWork({ ...done, state: "looking", endedAt: null })?.doing, "Kimi 在审");
  assert.deepEqual([lookedAtWork(done)?.state, lookedAtWork(done)?.doing], ["waiting", "Kimi 挑出 3 处毛病"]);
  assert.equal(lookedAtWork({ ...done, open: 1 })?.doing, "Kimi 还有 1 处毛病");
  assert.equal(lookedAtWork({ ...done, rest: "limit" })?.sub, "改了三遍还有，你来定");
  // Set aside, changed since, not known whether changed, on their way back, or come to nothing: nothing to answer here.
  assert.equal(lookedAtWork({ ...done, rest: "unchanged" })?.sub, "发回去过，它没改，等你看");
  // A later one that came to nothing takes none back.
  for (const state of ["failed", "stopped"] as const) assert.equal(lookedAtWork({ ...done, state })?.doing, "还有 3 处毛病");
  for (const more of [{ open: 0 }, { changedSince: 2 }, { changedSince: null }, { fixing: true }, { state: "failed" as const, open: 0, found: 0 }]) assert.equal(lookedAtWork({ ...done, ...more }), null, JSON.stringify(more));
});

test("the line of the conversation: only of one that was done, and a later one says so", () => {
  assert.equal(reviewNote({ ...done, state: "looking", endedAt: null }, false), null);
  assert.equal(reviewNote(done, false)?.noted?.words, "Kimi 审完，挑出 3 处");
  assert.equal(reviewNote({ ...done, found: 0, open: 0 }, false)?.noted?.words, "Kimi 审完，没挑出毛病");
  // One set aside the time before is counted in `found` of the next: it is not said to have been named again.
  assert.equal(reviewNote({ ...done, found: 1, open: 0, round: 2 }, false)?.noted?.words, "Kimi 又审一遍，没有要改的");
  assert.equal(reviewNote({ ...done, found: 0, open: 0, round: 2 }, false)?.noted?.words, "Kimi 又审一遍，没挑出毛病");
  assert.equal(reviewNote(done, true)?.noted?.words, "Kimi 又审一遍，挑出 3 处");
  assert.equal(reviewNote(done, false)?.at, done.endedAt);
});
