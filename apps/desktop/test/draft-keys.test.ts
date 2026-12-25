import assert from "node:assert/strict";
import { test } from "node:test";
import { isWordsKept, unservedKey } from "../src/shared/draft-keys";

test("that 不好用 is chosen is nobody's words: signing out does not count it as something unsent", () => {
  assert.equal(isWordsKept(unservedKey("task", "delivery")), false);
  assert.equal(isWordsKept("words:task:delivery:use"), true);
});
