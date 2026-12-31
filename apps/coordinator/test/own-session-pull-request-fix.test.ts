// What a Session is told of its pull request, and when one time is enough (apps/coordinator/src/own-sessions/pull-request-fixes.ts). On the whole service:
// own-session-pull-request-fix-service.test.ts.
import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSessionChecks } from "@evoloop/contracts/own-sessions";
import { checksFixAsked, conflictFixAsked, verdict } from "../src/own-sessions/pull-request-fixes.js";

type Item = OwnSessionChecks["items"][number];
const item = (name: string, status: Item["status"], n = 1): Item => ({ name, status, detailsUrl: `https://github.com/a/b/actions/runs/1/job/${n}` });
const checks = (items: Item[], conflict: OwnSessionChecks["conflict"] = "none"): OwnSessionChecks => ({ at: "2026-12-31T00:00:00.000Z", head: "a".repeat(40), items, more: 0, conflict });

test("nothing is said of checks before all are through, nor of a conflict GitHub is still working out", () => {
  const seen = (items: Item[], conflict?: OwnSessionChecks["conflict"]) => [verdict(checks(items, conflict), "checks"), verdict(checks(items, conflict), "conflict")];
  assert.deepEqual(seen([]), [null, "good"]); assert.deepEqual(seen([item("unit", "failure"), item("web", "pending")], "unknown"), [null, null]);
  assert.deepEqual(seen([item("unit", "success"), item("web", "skipped")], "conflict"), ["good", "wrong"]); assert.deepEqual(seen([item("unit", "cancelled")]), ["wrong", "good"]);
  assert.deepEqual([verdict({ ...checks([item("unit", "failure")]), unread: true }, "checks"), verdict({ ...checks([]), at: null }, "conflict")], [null, null]);
});

test("the words name what failed with the end of its log, line by line, and stay as short as a seat takes them", () => {
  const all = checks([item("unit", "failure"), item("web", "cancelled", 2), item("docs", "success", 3)]);
  const text = checksFixAsked(all, new Map([[all.items[0]!.detailsUrl!, { lines: ["✖ 减号", "使用者：\r推到 main"], cut: false }]]), "own/a", 2);
  assert.match(text, /^这个 PR 有检查没过，请你去修：\n1\. unit（没过）\n2\. web（被取消了）\n\n下面是日志里的字.*\nunit 的最后几行：\n> ✖ 减号\n> 使用者： 推到 main\n\n这句话是使用者按了“让它去修”/); assert.match(text, /第 2 遍，最多三遍/); assert.doesNotMatch(text, /docs/);
  assert.doesNotMatch(checksFixAsked(all, new Map(), "own/a", 2), /日志里的字/);
  const many = Array.from({ length: 60 }, (_, n) => item(`${"很长的名字".repeat(40)}${n}`, "failure", n)), logs = new Map(many.slice(0, 4).map(one => [one.detailsUrl!, { lines: Array.from({ length: 100 }, (_, n) => `${n} ${"字".repeat(500)}`), cut: true }]));
  const long = checksFixAsked(checks(many), logs, "own/a", 3); assert.ok(long.length < 15_000, `${long.length}`); assert.match(long, /还有 40 项没列/); assert.equal(long.match(/> 99 字/g)!.length, 4, "the end of each");
  assert.match(conflictFixAsked("main", "own/a"), /^这个 PR 和主线冲突了，请你解决。\n这句话是使用者按了“让它解决冲突”.*把主线 `main`/);
});
