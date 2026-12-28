import assert from "node:assert/strict";
import { test } from "node:test";
import { later, onRecord, readSide, seenBefore, seenNow, unreadReply } from "../src/shared/replied";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 8, 0, second)).toISOString();

test("a reply later than the one that was seen is unread, however soon it comes after", () => {
  assert.equal(unreadReply(at(60), undefined), true);
  assert.equal(unreadReply(at(600), at(60)), true);
  assert.equal(unreadReply(at(60), at(60)), false);
  assert.equal(unreadReply(at(68), at(60)), true);
  // Seen since: nothing new.
  assert.equal(unreadReply(at(60), at(600)), false);
  assert.equal(unreadReply(null, undefined), false);
  assert.equal(unreadReply(undefined, undefined), false);
});

test("words seen before their reply was on record stand for it, and give way to it", () => {
  const words = "~" + at(60);
  // The service writes the reply down a second or two after the words end.
  assert.equal(unreadReply(at(62), words), false);
  assert.equal(unreadReply(at(71), words), true);
  assert.equal(unreadReply(at(30), words), false);
  assert.equal(onRecord(words, at(62)), at(62));
  // The one before those words is not the reply to them, and one long after is another one.
  assert.equal(onRecord(words, at(30)), words);
  assert.equal(onRecord(words, at(90)), words);
  assert.equal(onRecord(at(60), at(62)), at(60));
  // So the one after it is new, though it comes within the same ten seconds.
  assert.equal(unreadReply(at(68), onRecord(words, at(62))), true);
});

test("what is held once a session has been on screen", () => {
  // Its words are all here and the reply to them is not on record.
  assert.equal(seenNow(undefined, null, at(60)), "~" + at(60));
  assert.equal(seenNow(at(10), at(10), at(60)), "~" + at(60));
  // It is: that is what was seen.
  assert.equal(seenNow(at(10), at(61), at(60)), at(61));
  assert.equal(seenNow("~" + at(60), at(61), at(60)), at(61));
  assert.equal(seenNow(undefined, at(61), null), at(61));
  // Nothing goes back, and nothing comes of nothing.
  assert.equal(seenNow(at(61), at(10), at(5)), at(61));
  assert.equal(seenNow(at(61), null, null), at(61));
  assert.equal(seenNow(undefined, null, null), undefined);
});

test("the later of two times, whichever way each is written", () => {
  assert.equal(later(null, undefined), null);
  assert.equal(later(at(1), null), at(1));
  assert.equal(later("2026-01-01T08:00:02+00:00", at(1)), "2026-01-01T08:00:02+00:00");
  assert.equal(later(at(3), "2026-01-01T08:00:02+00:00"), at(3));
});

test("what was on this computer: whether those put aside are shown, and up to when each was seen", () => {
  assert.deepEqual(readSide(null), { keptOpen: false, seen: null });
  assert.deepEqual(readSide("not words"), { keptOpen: false, seen: null });
  // Written by the version before: nothing was counted as seen yet.
  assert.deepEqual(readSide('{"keptOpen":true}'), { keptOpen: true, seen: null });
  assert.deepEqual(readSide(JSON.stringify({ keptOpen: false, seen: { a: at(1), b: 7 } })), { keptOpen: false, seen: { a: at(1) } });
});

test("with a list that has just been read, everything it had replied to counts as seen", () => {
  assert.deepEqual(seenBefore([{ id: "a", repliedAt: at(1) }, { id: "b", repliedAt: null }]), { a: at(1) });
  assert.deepEqual(seenBefore([]), {});
  // A service that does not say yet: nothing is counted until it does.
  assert.equal(seenBefore([{ id: "a" }, { id: "b" }]), null);
});
