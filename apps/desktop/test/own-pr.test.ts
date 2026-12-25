import assert from "node:assert/strict";
import test from "node:test";
import { prButton } from "../src/renderer/pages/scene/asked";

const own = (problem: string | null, version = 3) => ({ problem, pullRequest: null, version });
const failed = "没建成 PR：这条分支还没推上去";

test("a pull request that was asked for and not made can be asked again at once", () => {
  assert.deepEqual(prButton(own(null), false, undefined), { words: "提交并创建 PR", off: false, again: false });
  assert.deepEqual(prButton(own(null), true, 3), { words: "已经让它去做", off: true, again: false });
  // It failed while the press is still remembered: the button does not wait that out.
  assert.deepEqual(prButton(own(failed, 4), true, 3), { words: "再试一次", off: false, again: true });
  assert.deepEqual(prButton(own(failed), false, undefined), { words: "再试一次", off: false, again: true });
  // Just pressed, and what is read is still from before the press: not offered twice.
  assert.deepEqual(prButton(own(failed), true, 3), { words: "已经让它去做", off: true, again: false });
  // Another trouble of the Session says nothing about its pull request, and one that exists is not asked for.
  assert.equal(prButton(own("没读到改动"), false, undefined).again, false);
  assert.equal(prButton({ ...own(failed), pullRequest: { number: 1, url: "u", state: "open" } }, false, undefined).again, false);
});
