import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSessionChecks } from "@evoloop/contracts/own-sessions";
import { counted, prShown, tellingLine } from "../src/renderer/pages/scene/pr-checks";

type Status = OwnSessionChecks["items"][number]["status"];
const checks = (statuses: Status[], more: Partial<OwnSessionChecks> = {}): OwnSessionChecks =>
  ({ at: "2026-01-01T00:00:00Z", head: "a".repeat(40), items: statuses.map((status, at) => ({ name: `check ${at}`, status, detailsUrl: null })), more: 0, conflict: "none", ...more });
const seen = (given: OwnSessionChecks | undefined, settled = true) => { const { words, marks, line } = prShown("open", given, settled); return [words, ...marks, line]; };

test("the numbers beside the checks are only those that are known", () => {
  assert.deepEqual(counted(checks(["failure", "cancelled", "pending", "success", "skipped"])), { total: 5, failed: 2, pending: 1, atLeast: false, passed: 2 });
  // The worst are listed first: after one that passed, all that is left out passed too.
  assert.deepEqual(counted(checks(["failure", "success"], { more: 7 })), { total: 9, failed: 1, pending: 0, atLeast: false, passed: 8 });
  assert.deepEqual(counted(checks(["failure", "pending"], { more: 7 })), { total: 9, failed: 1, pending: 1, atLeast: false, passed: null });
  assert.deepEqual(counted(checks(["failure", "cancelled"], { more: 7 })), { total: 9, failed: 2, pending: 0, atLeast: true, passed: null });
});

test("nothing but every check passed, no conflict, all of it pushed and nobody at work is the person's to merge", () => {
  const good = checks(["success", "skipped"]), pushed = { ...good, pushed: true as const };
  assert.deepEqual(seen(pushed), ["等你", "done", "yours", null]);
  // Not said to be all pushed, or something left to do here: all passed is only that.
  assert.deepEqual(seen(good), ["都过了", "done", null, null]);
  assert.deepEqual(seen(pushed, false), ["都过了", "done", null, null]);
  assert.deepEqual(seen({ ...pushed, conflict: "conflict" }), ["有冲突", "done", "red", null]);
  assert.deepEqual(seen({ ...pushed, unread: true }), ["没读到", "done", null, "unread"]);
  assert.deepEqual(seen({ ...good, conflict: "unknown" }), ["在看冲突", "done", "now", "conflict_unknown"]);
  assert.deepEqual(seen({ ...good, conflict: "conflict" }), ["有冲突", "done", "red", null]);
  assert.deepEqual(seen({ ...good, unread: true }), ["没读到", "done", null, "unread"]);
  assert.deepEqual(seen(checks(["pending", "success"])), ["在检查", "now", null, null]);
  assert.deepEqual(seen(checks(["cancelled", "pending", "success"])), ["1 项没过", "red", null, null]);
  assert.deepEqual(seen(checks(["failure"], { more: 3 })), ["至少 1 项没过", "red", null, null]);
  assert.deepEqual(seen(checks([])), ["还没开始", null, null, "none_yet"]);
  assert.deepEqual(seen(checks([], { at: null, conflict: "unknown" })), ["开着", null, null, "not_yet"]);
  assert.deepEqual(seen(checks([], { at: null, conflict: "unknown", unread: true })), ["开着", null, null, "unread"]);
  assert.deepEqual(seen(undefined), ["开着", null, null, "unsaid"]);
  assert.deepEqual(["merged", "closed"].map(state => { const { words, marks } = prShown(state as "merged", undefined, true); return [words, ...marks]; }), [["合了", null, "done"], ["关了", null, null]]);
});

test("merged, the step of the checks says how they stood by then, and nothing where that was not settled or not read", () => {
  const then = (given: OwnSessionChecks) => { const { marks, notes } = prShown("merged", given, true); return [marks[0], notes[0]]; };
  assert.deepEqual(then(checks(["success", "skipped"])), ["done", "2 项都过了"]);
  assert.deepEqual(then(checks(["failure", "success", "pending"])), ["red", "3 项，1 项没过"]);
  for (const given of [checks(["success", "pending"]), checks([]), checks(["success"], { unread: true }), checks([], { at: null })]) assert.deepEqual(then(given), [null, ""]);
});

test("a log is stood on the line that says what failed", () => {
  assert.equal(tellingLine(["TypeError: early", "ok", "✖ failing tests:", "", "  AssertionError [ERR_ASSERTION]: 16", "error: Process completed with exit code 1."]), 2);
  assert.equal(tellingLine(["> tsc", "src/a.ts(3,5): error TS2322: no", "error: Process completed with exit code 2."]), 1);
  assert.equal(tellingLine(["ran", "  AssertionError [ERR_ASSERTION]: 16"]), 1);
  // Run again and again (scripts/lib/new-tests.mjs): which test it was, not the reason of a later one.
  assert.equal(tellingLine(["4 runs", "red: test/a.test.ts: opens", "  locator.waitFor: Timeout 5000ms exceeded.", "red: test/b.test.ts: closes", "  AssertionError [ERR_ASSERTION]: 1"]), 1);
  assert.equal(tellingLine(["0 errors", "done", "error: Process completed with exit code 1."]), -1);
});
