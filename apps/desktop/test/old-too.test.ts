import assert from "node:assert/strict";
import { test } from "node:test";
import type { SceneCheck, SceneCommand } from "@evoloop/contracts/scene";
import { checkedRun, oldToo } from "../src/renderer/pages/scene/old-too";

const check = (more: Partial<SceneCheck> = {}): SceneCheck => ({ command: "npm test", passed: false, staleSinceChange: false, failedOnOldToo: { count: 2, names: ["a", "b"] }, ...more });
const run = (entryId: string, command: string, more: Partial<SceneCommand> = {}): SceneCommand =>
  ({ entryId, turnId: "t", nativeItemId: entryId, command, state: "failed", exitCode: 1, startedAt: null, endedAt: null, check: false, ...more });

test("said only of a check that did not pass, of the code as it is, and only where the service gives it", () => {
  assert.equal(oldToo(check()), "旧代码上跑，这 2 条也没过");
  for (const given of [null, check({ passed: true }), check({ passed: null }), check({ staleSinceChange: true }), check({ failedOnOldToo: undefined as never })]) assert.equal(oldToo(given), null);
});

test("it is told of the last failed run of that very command, not of one that was given more", () => {
  const commands = [run("a", "npm test"), run("b", "cd x && npm test 2>&1 | tail -5"), run("c", "npm test -- login"), run("d", "npm test", { state: "completed", exitCode: 0, check: true })];
  assert.equal(checkedRun(commands, check())?.entryId, "b");
  assert.equal(checkedRun(commands, check({ command: "npm test -- login" }))?.entryId, "c");
  assert.equal(checkedRun([run("e", "npm test && npm run lint")], check({ command: "npm test && npm run lint" }))?.entryId, "e");
  assert.equal(checkedRun([run("f", "npm  test;echo done")], check())?.entryId, "f");
  assert.equal(checkedRun([run("g", "npm run test"), run("h", "pnpm test")], check()), null);
});
