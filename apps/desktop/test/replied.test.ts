import assert from "node:assert/strict";
import { test } from "node:test";
import { later, readSide, seenBefore, unreadReply } from "../src/shared/replied";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 8, 0, second)).toISOString();

test("a reply later than what was seen is unread, and one on record a moment after its words is not", () => {
  assert.equal(unreadReply(at(60), undefined), true);
  assert.equal(unreadReply(at(600), at(60)), true);
  assert.equal(unreadReply(at(60), at(60)), false);
  // Seen up to when the words ended; the service writes the reply down a second or two after.
  assert.equal(unreadReply(at(62), at(60)), false);
  assert.equal(unreadReply(at(71), at(60)), true);
  // Seen since: nothing new.
  assert.equal(unreadReply(at(60), at(600)), false);
  assert.equal(unreadReply(null, undefined), false);
  assert.equal(unreadReply(undefined, undefined), false);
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
