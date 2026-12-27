import assert from "node:assert/strict";
import test from "node:test";
import { dotLook, dotText, room, saidOf, squareLook, stretchWords } from "../src/renderer/pages/schedule/look";

const green = /--role-green/;

test("on the day's line what is done is green; the small ones of what comes round often stay grey", () => {
  assert.match(dotLook("done", false), green);
  assert.doesNotMatch(dotLook("done", true), green);
});

test("only what was seen to go well, and on time, is green", () => {
  for (const look of ["late", "doing", "cancelled", "queued", "past", "ahead", "skipped", "missed", "failed", "seen", "unsure", "waiting"] as const) assert.doesNotMatch(dotLook(look, false), green, look);
  for (const ran of ["late", "open", "cancelled", "skipped", "queued", "unknown", "failed", "missed", "seen"] as const) assert.doesNotMatch(squareLook(ran), green, ran);
  assert.match(squareLook("done"), green);
});

test("the last times are small squares, not pills", () => {
  for (const ran of ["done", "late", "missed", "seen"] as const) {
    assert.match(squareLook(ran), /\brounded-\[2px\]/, ran);
    assert.doesNotMatch(squareLook(ran), /\brounded-(sm|md|lg|full)\b/, ran);
  }
});

test("nothing is written beside the dots of a row that comes round often", () => {
  assert.equal(dotText("skipped", { often: true, named: false }), null);
  assert.equal(dotText("done", { often: true, named: true }), null);
  assert.equal(dotText("skipped", { often: false, named: false }), "said");
  assert.equal(dotText("done", { often: false, named: true }), "time");
  assert.equal(dotText("done", { often: false, named: false }), null);
  assert.equal(saidOf.past, "不知道", "with an older service nothing is known of a passed time");
});

test("the day is drawn along the rows only where its hours can be read: in a window 900 wide it is left out, the seven days stay side by side", () => {
  // The list is the window less the sidebar: 652 in a window 900 wide, 772 beside an opened row at 1440.
  assert.deepEqual(room(652), { hours: false, across: true, recent: true, step: 6 });
  assert.deepEqual(room(772), { hours: true, across: true, recent: true, step: 6 });
  assert.deepEqual(room(1100), { hours: true, across: true, recent: true, step: 3 });
  assert.deepEqual(room(470), { hours: false, across: false, recent: false, step: 6 });
  assert.deepEqual(room(null), { hours: true, across: true, recent: true, step: 3 }, "not measured yet");
});

test("a stretch of a band with one record in it is said by that one time", () => {
  assert.equal(stretchWords("23:32", "23:40"), "23:32 到 23:40");
  assert.equal(stretchWords("23:40", "23:40"), "23:40");
});
