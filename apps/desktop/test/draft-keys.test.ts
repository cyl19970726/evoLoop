import assert from "node:assert/strict";
import { test } from "node:test";
import { aboutSentKey, isWordsKept, unservedKey } from "../src/shared/draft-keys";

test("that 不好用 is chosen is nobody's words: signing out does not count it as something unsent", () => {
  assert.equal(isWordsKept(unservedKey("task", "delivery")), false);
  assert.equal(isWordsKept("words:task:delivery:use"), true);
});

test("words on their way to the lead are counted where they are sent from, not a second time by the record of them", () => {
  assert.equal(isWordsKept(aboutSentKey("member")), false);
  assert.equal(isWordsKept("about:member"), true, "typed and not sent");
});
