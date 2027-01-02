import assert from "node:assert/strict";
import { test } from "node:test";
import type { SceneCheck, SceneCommand } from "@evoloop/contracts/scene";
import { oldToo, oldTooOf } from "../src/renderer/pages/scene/old-too";

const check = (more: Partial<SceneCheck> = {}): SceneCheck => ({ command: "npm test", passed: false, staleSinceChange: false, failedOnOldToo: { count: 2, names: ["a", "b"], runs: [{ nativeItemId: "n1", count: 1, names: ["a"] }] }, ...more });
test("said only of a check that did not pass, of the code as it is, and only where the service gives it", () => {
  assert.equal(oldToo(check()), "旧代码上跑，这 2 条也没过");
  for (const given of [null, check({ passed: true }), check({ passed: null }), check({ staleSinceChange: true }), check({ failedOnOldToo: undefined as never })]) assert.equal(oldToo(given), null);
});

test("of one command only where the service names it, with its own count and names; the same words say nothing", () => {
  const run = (nativeItemId: string | null): SceneCommand => ({ entryId: "e", turnId: "t", nativeItemId, command: "npm test", state: "failed", exitCode: 1, startedAt: null, endedAt: null, check: false });
  assert.deepEqual(oldTooOf(check(), run("n1")), { words: "旧代码上跑，这 1 条也没过", names: ["a"], count: 1 });
  for (const [given, of] of [[check(), run("n2")], [check(), run(null)], [check({ staleSinceChange: true }), run("n1")]] as const) assert.equal(oldTooOf(given, of), null);
});
