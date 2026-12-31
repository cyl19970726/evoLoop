import assert from "node:assert/strict";
import { test } from "node:test";
import type { SceneCheck } from "@evoloop/contracts/scene";
import { oldToo } from "../src/renderer/pages/scene/old-too";

const check = (more: Partial<SceneCheck> = {}): SceneCheck => ({ command: "npm test", passed: false, staleSinceChange: false, failedOnOldToo: { count: 2, names: ["a", "b"] }, ...more });
test("said only of a check that did not pass, of the code as it is, and only where the service gives it", () => {
  assert.equal(oldToo(check()), "旧代码上跑，这 2 条也没过");
  for (const given of [null, check({ passed: true }), check({ passed: null }), check({ staleSinceChange: true }), check({ failedOnOldToo: undefined as never })]) assert.equal(oldToo(given), null);
});
